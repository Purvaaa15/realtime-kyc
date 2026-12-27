# digilocker.py
# DigiLocker OAuth 2.0 + PKCE client, XMLDSig signature verifier,
# issuer record normalizer, cross-check engine, and built-in local Sandbox.
#
# Supports:
#   - Live Mode    (DIGILOCKER_MODE=live, or auto when DIGILOCKER_CLIENT_ID is set)
#   - Sandbox Mode (DIGILOCKER_MODE=sandbox, or auto when credentials are blank)
#
# Both modes run through the exact same FastAPI OAuth callback -> fetch ->
# signature verification -> cross-check -> Fraud Engine pipeline.

from __future__ import annotations

import base64
import hashlib
import html
import json
import os
import re
import secrets
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from typing import Any
from urllib.parse import urlencode

import httpx
from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID

from session_manager import redis_client

# Short-lived OAuth state & token cache fallback when Redis is unavailable
_memory_dl_store: dict[str, tuple[float, str]] = {}
DL_STATE_TTL = 600  # 10 minutes

# In-memory RSA-2048 CA/Signer keypair for Sandbox XMLDSig generation & verification
_SANDBOX_PRIVATE_KEY: rsa.RSAPrivateKey | None = None
_SANDBOX_CERT_DER: bytes | None = None


def _get_sandbox_signing_material() -> tuple[rsa.RSAPrivateKey, bytes]:
    """Lazily generate an RSA-2048 X.509 certificate for verifiable Sandbox XMLs."""
    global _SANDBOX_PRIVATE_KEY, _SANDBOX_CERT_DER
    if _SANDBOX_PRIVATE_KEY is None or _SANDBOX_CERT_DER is None:
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        subject = issuer = x509.Name([
            x509.NameAttribute(NameOID.COUNTRY_NAME, "IN"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "PehchaanAI DigiLocker Sandbox"),
            x509.NameAttribute(NameOID.COMMON_NAME, "sandbox-issuer.pehchaanai.local"),
        ])
        now = datetime.utcnow()
        cert = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(issuer)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(days=365))
            .sign(key, hashes.SHA256())
        )
        _SANDBOX_PRIVATE_KEY = key
        _SANDBOX_CERT_DER = cert.public_bytes(serialization.Encoding.DER)
    return _SANDBOX_PRIVATE_KEY, _SANDBOX_CERT_DER


# ---------------------------------------------------------------
# CONFIGURATION
# ---------------------------------------------------------------
def get_digilocker_config() -> dict[str, Any]:
    mode_raw = (os.getenv("DIGILOCKER_MODE") or "auto").strip().lower()
    client_id = (os.getenv("DIGILOCKER_CLIENT_ID") or "").strip()
    client_secret = (os.getenv("DIGILOCKER_CLIENT_SECRET") or "").strip()
    redirect_uri = (os.getenv("DIGILOCKER_REDIRECT_URI") or "").strip()

    if mode_raw == "live":
        sandbox = False
    elif mode_raw == "sandbox":
        sandbox = True
    else:
        sandbox = not (bool(client_id) and bool(client_secret))

    base_url = (os.getenv("DIGILOCKER_BASE_URL") or "https://api.digitallocker.gov.in").rstrip("/")
    return {
        "mode": "sandbox" if sandbox else "live",
        "sandbox": sandbox,
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": redirect_uri,
        "authorize_url": (os.getenv("DIGILOCKER_AUTHORIZE_URL") or f"{base_url}/public/oauth2/1/authorize").strip(),
        "token_url": (os.getenv("DIGILOCKER_TOKEN_URL") or f"{base_url}/public/oauth2/1/token").strip(),
        "issued_url": (os.getenv("DIGILOCKER_ISSUED_URL") or f"{base_url}/public/oauth2/2/files/issued").strip(),
        "eaadhaar_url": (os.getenv("DIGILOCKER_EAADHAAR_URL") or f"{base_url}/public/oauth2/3/xml/eaadhaar").strip(),
        "file_url_prefix": (os.getenv("DIGILOCKER_FILE_URL") or f"{base_url}/public/oauth2/1/file").strip(),
        "issuer_cert_pem": (os.getenv("DIGILOCKER_ISSUER_CERT_PEM") or "").strip(),
    }


# ---------------------------------------------------------------
# SHORT-LIVED STATE / TOKEN STORAGE (Redis + In-Memory Fallback)
# ---------------------------------------------------------------
def _cache_set(key: str, value: dict[str, Any], ttl: int = DL_STATE_TTL) -> None:
    payload = json.dumps(value)
    try:
        redis_client.setex(key, ttl, payload)
        return
    except Exception:
        pass
    _memory_dl_store[key] = (time.time() + ttl, payload)


def _cache_get(key: str) -> dict[str, Any] | None:
    try:
        raw = redis_client.get(key)
        if raw:
            return json.loads(raw)
    except Exception:
        pass

    item = _memory_dl_store.get(key)
    if not item:
        return None
    expires_at, raw = item
    if time.time() > expires_at:
        _memory_dl_store.pop(key, None)
        return None
    return json.loads(raw)


def _cache_pop(key: str) -> dict[str, Any] | None:
    data = _cache_get(key)
    _cache_delete(key)
    return data


def _cache_delete(key: str) -> None:
    try:
        redis_client.delete(key)
    except Exception:
        pass
    _memory_dl_store.pop(key, None)


# ---------------------------------------------------------------
# PKCE & OAUTH AUTHORIZATION HELPERS
# ---------------------------------------------------------------
def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def create_oauth_init(session_id: str, callback_url: str, sandbox_base_url: str) -> dict[str, Any]:
    """Create PKCE verifier/challenge and CSRF state bound to the active KYC session."""
    cfg = get_digilocker_config()
    state = secrets.token_urlsafe(24)
    code_verifier = secrets.token_urlsafe(48)
    code_challenge = _b64url(hashlib.sha256(code_verifier.encode("ascii")).digest())

    _cache_set(
        f"dl_state:{state}",
        {
            "session_id": session_id,
            "code_verifier": code_verifier,
            "mode": cfg["mode"],
            "created_at": datetime.utcnow().isoformat(),
        },
        ttl=DL_STATE_TTL,
    )

    if cfg["sandbox"]:
        query = urlencode({"state": state, "session_id": session_id})
        auth_url = f"{sandbox_base_url}?{query}"
    else:
        redirect_uri = cfg["redirect_uri"] or callback_url
        query = urlencode({
            "response_type": "code",
            "client_id": cfg["client_id"],
            "redirect_uri": redirect_uri,
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        })
        auth_url = f"{cfg['authorize_url']}?{query}"

    return {
        "auth_url": auth_url,
        "state": state,
        "mode": cfg["mode"],
        "sandbox": cfg["sandbox"],
    }


def save_sandbox_grant(
    state: str,
    doc_type: str = "ADHAR",
    scenario: str = "match",
    custom_name: str = "",
    custom_dob: str = "",
    custom_id_number: str = "",
    portrait_b64: str = "",
) -> str | None:
    """Issue a single-use Sandbox authorization code bound to the OAuth state."""
    state_data = _cache_get(f"dl_state:{state}")
    if not state_data:
        return None

    dob_clean = custom_dob.strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", dob_clean):
        try:
            dob_clean = datetime.strptime(dob_clean, "%Y-%m-%d").strftime("%d/%m/%Y")
        except ValueError:
            pass

    code = f"sbx_{secrets.token_urlsafe(18)}"
    _cache_set(
        f"dl_sbx_code:{code}",
        {
            "session_id": state_data["session_id"],
            "state": state,
            "doc_type": (doc_type or "ADHAR").upper(),
            "scenario": (scenario or "match").lower(),
            "custom_name": custom_name.strip(),
            "custom_dob": dob_clean,
            "custom_id_number": custom_id_number.strip(),
            "portrait_b64": portrait_b64.strip(),
        },
        ttl=300,
    )
    return code


async def complete_oauth_callback(code: str, state: str, callback_url: str) -> dict[str, Any]:
    """
    Validate single-use CSRF state and exchange authorization code server-side.
    Tokens stay strictly in server-side Redis/memory cache and are never sent to the browser.
    """
    state_record = _cache_pop(f"dl_state:{state}")
    if not state_record:
        raise ValueError("Invalid or expired DigiLocker OAuth state")

    session_id = state_record["session_id"]
    cfg = get_digilocker_config()

    if state_record.get("mode") == "sandbox" or cfg["sandbox"]:
        grant = _cache_pop(f"dl_sbx_code:{code}")
        if not grant or grant.get("session_id") != session_id:
            raise ValueError("Invalid or expired Sandbox authorization code")

        _cache_set(
            f"dl_token:{session_id}",
            {
                "mode": "sandbox",
                "access_token": f"sandbox_tok_{secrets.token_urlsafe(12)}",
                "grant": grant,
            },
            ttl=DL_STATE_TTL,
        )
        return {"session_id": session_id, "mode": "sandbox", "doc_type": grant.get("doc_type", "ADHAR")}

    redirect_uri = cfg["redirect_uri"] or callback_url
    payload = {
        "code": code,
        "grant_type": "authorization_code",
        "client_id": cfg["client_id"],
        "client_secret": cfg["client_secret"],
        "redirect_uri": redirect_uri,
        "code_verifier": state_record["code_verifier"],
    }
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(cfg["token_url"], data=payload)
        if resp.status_code >= 400:
            raise RuntimeError(f"DigiLocker token exchange failed ({resp.status_code})")
        token_data = resp.json()

    access_token = token_data.get("access_token")
    if not access_token:
        raise RuntimeError("DigiLocker token response did not include access_token")

    _cache_set(
        f"dl_token:{session_id}",
        {
            "mode": "live",
            "access_token": access_token,
            "digilocker_id": token_data.get("digilockerid"),
            "name": token_data.get("name"),
            "dob": token_data.get("dob"),
        },
        ttl=DL_STATE_TTL,
    )
    return {"session_id": session_id, "mode": "live"}


def has_active_digilocker_token(session_id: str) -> dict[str, Any] | None:
    return _cache_get(f"dl_token:{session_id}")


# ---------------------------------------------------------------
# XML SECURITY & CRYPTOGRAPHIC SIGNATURE ENGINE
# ---------------------------------------------------------------
def _assert_safe_xml(xml_text: str) -> None:
    """Reject DOCTYPE/ENTITY declarations prior to parsing to prevent XXE attacks."""
    head = xml_text[:1024].upper()
    if "<!DOCTYPE" in head or "<!ENTITY" in head:
        raise ValueError("Unsafe XML rejected (DOCTYPE/ENTITY declarations are not permitted)")


def _strip_ns(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _find_child_ci(parent: ET.Element, target_name: str) -> ET.Element | None:
    for child in parent:
        if _strip_ns(child.tag).lower() == target_name.lower():
            return child
    return None


XMLDSIG_NS = "http://www.w3.org/2000/09/xmldsig#"


def _canonical_signed_info(si_el: ET.Element) -> bytes:
    """Canonicalize SignedInfo consistently regardless of ElementTree prefix state."""
    si_copy = ET.fromstring(ET.tostring(si_el, encoding="unicode"))
    # Strip any auto-generated ns0 prefix declarations by normalizing tags to local names with explicit xmldsig xmlns
    for node in si_copy.iter():
        node.tag = _strip_ns(node.tag)
    si_copy.set("xmlns", XMLDSIG_NS)
    return ET.canonicalize(ET.tostring(si_copy, encoding="unicode")).encode("utf-8")


def _sign_xml_document(root: ET.Element) -> bytes:
    """
    Attach an enveloped W3C Canonical XML (SHA-256 + RSA PKCS1v15) <Signature>
    node to a Sandbox XML document so verification runs real cryptography.
    """
    priv_key, cert_der = _get_sandbox_signing_material()
    payload_copy = ET.fromstring(ET.tostring(root, encoding="unicode"))
    canonical_payload = ET.canonicalize(ET.tostring(payload_copy, encoding="unicode"))
    digest_b64 = base64.b64encode(hashlib.sha256(canonical_payload.encode("utf-8")).digest()).decode("ascii")

    sig_el = ET.Element("Signature", {"xmlns": XMLDSIG_NS})
    signed_info = ET.SubElement(sig_el, "SignedInfo")
    ET.SubElement(signed_info, "CanonicalizationMethod", {"Algorithm": "http://www.w3.org/TR/2001/REC-xml-c14n-20010315"})
    ET.SubElement(signed_info, "SignatureMethod", {"Algorithm": "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"})
    ref_el = ET.SubElement(signed_info, "Reference", {"URI": ""})
    ET.SubElement(ref_el, "DigestMethod", {"Algorithm": "http://www.w3.org/2001/04/xmlenc#sha256"})
    dv_el = ET.SubElement(ref_el, "DigestValue")
    dv_el.text = digest_b64

    sig_bytes = priv_key.sign(_canonical_signed_info(signed_info), padding.PKCS1v15(), hashes.SHA256())

    sv_el = ET.SubElement(sig_el, "SignatureValue")
    sv_el.text = base64.b64encode(sig_bytes).decode("ascii")
    ki_el = ET.SubElement(sig_el, "KeyInfo")
    x509_data = ET.SubElement(ki_el, "X509Data")
    x509_cert = ET.SubElement(x509_data, "X509Certificate")
    x509_cert.text = base64.b64encode(cert_der).decode("ascii")

    root.append(sig_el)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def verify_xml_signature(xml_bytes: bytes, pinned_cert_pem: str = "") -> tuple[bool, str]:
    """
    Verify enveloped XMLDSig digest + RSA-SHA256 signature on an issuer XML document.
    Returns (is_valid, note).
    """
    try:
        xml_text = xml_bytes.decode("utf-8", errors="strict")
        _assert_safe_xml(xml_text)
        root = ET.fromstring(xml_text)
    except Exception as exc:
        return False, f"XML parse error: {exc}"

    sig_el = _find_child_ci(root, "Signature")
    if sig_el is None:
        return False, "Missing XML digital signature (<Signature> element)"

    signed_info = _find_child_ci(sig_el, "SignedInfo")
    sig_value_el = _find_child_ci(sig_el, "SignatureValue")
    key_info_el = _find_child_ci(sig_el, "KeyInfo")
    if signed_info is None or sig_value_el is None or not (sig_value_el.text or "").strip():
        return False, "Incomplete XMLDSig structure"

    ref_el = _find_child_ci(signed_info, "Reference")
    dv_el = _find_child_ci(ref_el, "DigestValue") if ref_el is not None else None
    if dv_el is None or not (dv_el.text or "").strip():
        return False, "Missing XMLDSig DigestValue"

    # Compute SHA-256 over enveloped payload with <Signature> removed
    unsigned_copy = ET.fromstring(xml_text)
    child_sig = _find_child_ci(unsigned_copy, "Signature")
    if child_sig is not None:
        unsigned_copy.remove(child_sig)
    canonical_doc = ET.canonicalize(ET.tostring(unsigned_copy, encoding="unicode"))
    computed_digest = base64.b64encode(hashlib.sha256(canonical_doc.encode("utf-8")).digest()).decode("ascii")

    if computed_digest != dv_el.text.strip():
        return False, "Document XML payload digest mismatch (content altered after signing)"

    cert = None
    trust_label = "embedded issuer certificate"
    if pinned_cert_pem:
        try:
            pem_bytes = pinned_cert_pem.encode("utf-8")
            if os.path.isfile(pinned_cert_pem):
                with open(pinned_cert_pem, "rb") as f:
                    pem_bytes = f.read()
            cert = x509.load_pem_x509_certificate(pem_bytes)
            trust_label = "pinned issuer X.509 certificate"
        except Exception as exc:
            return False, f"Invalid pinned issuer certificate: {exc}"
    elif key_info_el is not None:
        x509_data = _find_child_ci(key_info_el, "X509Data")
        x509_cert_el = _find_child_ci(x509_data, "X509Certificate") if x509_data is not None else None
        if x509_cert_el is not None and (x509_cert_el.text or "").strip():
            try:
                der = base64.b64decode(re.sub(r"\s+", "", x509_cert_el.text))
                cert = x509.load_der_x509_certificate(der)
            except Exception as exc:
                return False, f"Invalid X509Certificate in XMLDSig: {exc}"

    if cert is None:
        return False, "No X.509 public certificate available to verify XMLDSig"

    try:
        sig_bytes = base64.b64decode(re.sub(r"\s+", "", sig_value_el.text))
        cert.public_key().verify(sig_bytes, _canonical_signed_info(signed_info), padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature:
        return False, "RSA XMLDSig SignatureValue verification failed (signature tampered)"
    except Exception as exc:
        return False, f"Signature verification error: {exc}"

    try:
        cn_attrs = cert.subject.get_attributes_for_oid(NameOID.COMMON_NAME)
        cn = cn_attrs[0].value if cn_attrs else "Unknown Issuer"
    except Exception:
        cn = "Verified Issuer"

    return True, f"XMLDSig RSA-SHA256 verified ({trust_label}: {cn})"


# ---------------------------------------------------------------
# ISSUER RECORD PARSING (e-Aadhaar XML, PAN XML, DL JSON/XML)
# ---------------------------------------------------------------
def parse_eaadhaar_xml(xml_bytes: bytes, pinned_cert_pem: str = "") -> dict[str, Any]:
    sig_valid, sig_note = verify_xml_signature(xml_bytes, pinned_cert_pem=pinned_cert_pem)
    root = ET.fromstring(xml_bytes.decode("utf-8", errors="replace"))

    uid_data = None
    for el in root.iter():
        if _strip_ns(el.tag).lower() == "uiddata":
            uid_data = el
            break

    poi = _find_child_ci(uid_data, "Poi") if uid_data is not None else None
    pht = _find_child_ci(uid_data, "Pht") if uid_data is not None else None
    poa = _find_child_ci(uid_data, "Poa") if uid_data is not None else None

    uid_raw = ""
    if uid_data is not None:
        uid_raw = uid_data.attrib.get("uid") or ""
    if not uid_raw:
        uid_raw = root.attrib.get("referenceId") or root.attrib.get("uid") or ""

    digits = re.sub(r"\D", "", uid_raw)
    masked_id = f"XXXXXXXX{digits[-4:]}" if len(digits) >= 4 else uid_raw

    name = (poi.attrib.get("name") if poi is not None else None) or ""
    dob = (poi.attrib.get("dob") if poi is not None else None) or ""
    gender = (poi.attrib.get("gender") if poi is not None else None) or ""

    photo_bytes: bytes | None = None
    if pht is not None and (pht.text or "").strip():
        try:
            photo_bytes = base64.b64decode(re.sub(r"\s+", "", pht.text))
        except Exception:
            photo_bytes = None

    addr_parts = []
    if poa is not None:
        for k in ("loc", "vtc", "dist", "state", "pc"):
            val = (poa.attrib.get(k) or "").strip()
            if val:
                addr_parts.append(val)

    return {
        "fields": {
            "id_type": "Aadhaar Card",
            "id_number": masked_id or None,
            "name": name.strip() or None,
            "dob": dob.strip() or None,
            "gender": gender.strip() or None,
            "address": ", ".join(addr_parts) or None,
            "id_valid": sig_valid,
            "validation_note": sig_note,
        },
        "photo_bytes": photo_bytes,
        "signature_valid": sig_valid,
        "signature_note": sig_note,
    }


def parse_pan_xml(xml_bytes: bytes, pinned_cert_pem: str = "") -> dict[str, Any]:
    sig_valid, sig_note = verify_xml_signature(xml_bytes, pinned_cert_pem=pinned_cert_pem)
    root = ET.fromstring(xml_bytes.decode("utf-8", errors="replace"))

    cert_data = root
    for el in root.iter():
        tag = _strip_ns(el.tag).lower()
        if tag in ("certificatedata", "pan", "panrecord"):
            cert_data = el
            break

    pan_node = _find_child_ci(cert_data, "PAN") or cert_data
    person_node = _find_child_ci(cert_data, "IssuedTo")
    person_child = _find_child_ci(person_node, "Person") if person_node is not None else None

    pan_num = (pan_node.attrib.get("num") or pan_node.attrib.get("pan") or "").strip().upper()
    name = (
        (person_child.attrib.get("name") if person_child is not None else None)
        or pan_node.attrib.get("name")
        or ""
    ).strip()
    dob = (
        (person_child.attrib.get("dob") if person_child is not None else None)
        or pan_node.attrib.get("dob")
        or ""
    ).strip()

    return {
        "fields": {
            "id_type": "PAN Card",
            "id_number": pan_num or None,
            "name": name or None,
            "dob": dob or None,
            "id_valid": sig_valid and bool(re.match(r"^[A-Z]{5}[0-9]{4}[A-Z]$", pan_num)),
            "validation_note": sig_note,
        },
        "photo_bytes": None,
        "signature_valid": sig_valid,
        "signature_note": sig_note,
    }


# ---------------------------------------------------------------
# SANDBOX RECORD BUILDER (Matches OAuth / Issuer XML Schemas)
# ---------------------------------------------------------------
def _build_sandbox_document(grant: dict[str, Any], session_data: dict[str, Any]) -> tuple[bytes, str]:
    """
    Build an RSA-SHA256 signed XML document for sandbox verification/tamper testing.
    Uses either explicit form values, existing session OCR/applicant metadata, or realistic defaults.
    """
    doc_type = (grant.get("doc_type") or "ADHAR").upper()
    scenario = (grant.get("scenario") or "match").lower()
    ocr_fields = session_data.get("id_fields") or {}

    base_name = (
        grant.get("custom_name")
        or ocr_fields.get("name")
        or session_data.get("applicant_name")
        or "Aarav Sharma"
    ).strip()
    base_dob = (
        grant.get("custom_dob")
        or ocr_fields.get("dob")
        or "15/08/1998"
    ).strip()
    base_id = (
        grant.get("custom_id_number")
        or ocr_fields.get("id_number")
        or ("XXXX-XXXX-4821" if doc_type == "ADHAR" else "ABCDE1234F" if doc_type == "PANCR" else "MH1220200048192")
    ).strip()

    if scenario == "mismatch":
        # Deliberately conflict DOB + ID digits to test Cross-Check Fraud Detection
        issuer_name = base_name
        issuer_dob = "01/01/1991" if base_dob != "01/01/1991" else "05/05/1989"
        if doc_type == "ADHAR":
            issuer_id = "XXXXXXXX9907" if not str(base_id).endswith("9907") else "XXXXXXXX1102"
        elif doc_type == "PANCR":
            issuer_id = "ZZZZZ9999Z" if base_id != "ZZZZZ9999Z" else "XXXXX8888X"
        else:
            issuer_id = "DL9999999999999"
    else:
        issuer_name = base_name
        issuer_dob = base_dob
        issuer_id = base_id

    if doc_type == "PANCR":
        root = ET.Element("Certificate", {"language": "99", "name": "PAN Verification Record", "type": "PANCR"})
        cd = ET.SubElement(root, "CertificateData")
        ET.SubElement(cd, "PAN", {"num": issuer_id.upper(), "status": "Active"})
        issued_to = ET.SubElement(cd, "IssuedTo")
        ET.SubElement(issued_to, "Person", {"name": issuer_name, "dob": issuer_dob})
        signed_bytes = _sign_xml_document(root)
    else:
        # e-Aadhaar XML (UIDAI OfflinePaperlessKyc schema)
        digits = re.sub(r"\D", "", issuer_id)
        last4 = digits[-4:] if len(digits) >= 4 else "4821"
        root = ET.Element("OfflinePaperlessKyc", {"referenceId": f"{last4}20261228010000123"})
        uid_data = ET.SubElement(root, "UidData", {"uid": f"XXXXXXXX{last4}"})
        ET.SubElement(uid_data, "Poi", {"name": issuer_name, "dob": issuer_dob, "gender": "M"})
        ET.SubElement(uid_data, "Poa", {"loc": "Kothrud", "vtc": "Pune", "dist": "Pune", "state": "Maharashtra", "pc": "411038"})
        portrait_b64 = grant.get("portrait_b64") or ""
        if portrait_b64:
            if "," in portrait_b64:
                portrait_b64 = portrait_b64.split(",", 1)[1]
            pht = ET.SubElement(uid_data, "Pht")
            pht.text = portrait_b64
        signed_bytes = _sign_xml_document(root)

    if scenario == "tamper_sig":
        # Corrupt one byte of SignatureValue after signing to prove XMLDSig catches tampering
        text = signed_bytes.decode("utf-8")
        m = re.search(r"<SignatureValue>([A-Za-z0-9+/=]+)</SignatureValue>", text)
        if m:
            sig_val = m.group(1)
            flipped = ("B" if sig_val[0] == "A" else "A") + sig_val[1:]
            text = text[:m.start(1)] + flipped + text[m.end(1):]
            signed_bytes = text.encode("utf-8")

    return signed_bytes, ("PANCR" if doc_type == "PANCR" else "ADHAR")


# ---------------------------------------------------------------
# FETCH & LIST OPERATIONS (Live + Sandbox)
# ---------------------------------------------------------------
async def list_issued_documents(session_id: str) -> list[dict[str, Any]]:
    tok = _cache_get(f"dl_token:{session_id}")
    if not tok:
        raise ValueError("DigiLocker session is not connected or has expired")

    if tok.get("mode") == "sandbox":
        grant = tok.get("grant") or {}
        dt = grant.get("doc_type", "ADHAR")
        return [
            {
                "name": "Aadhaar Card (e-KYC XML)",
                "type": "ADHAR",
                "uri": "in.gov.uidai-ADHAR-sandbox",
                "issuer": "UIDAI (Sandbox)",
                "selected": dt == "ADHAR",
            },
            {
                "name": "PAN Verification Record",
                "type": "PANCR",
                "uri": "in.gov.incometax-PANCR-sandbox",
                "issuer": "Income Tax Dept (Sandbox)",
                "selected": dt == "PANCR",
            },
        ]

    cfg = get_digilocker_config()
    headers = {"Authorization": f"Bearer {tok['access_token']}"}
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(cfg["issued_url"], headers=headers)
        if resp.status_code >= 400:
            raise RuntimeError(f"DigiLocker issued docs error ({resp.status_code})")
        body = resp.json()

    items = body.get("items") or []
    return [
        {
            "name": item.get("name") or item.get("description") or item.get("doctype"),
            "type": item.get("doctype") or "DOC",
            "uri": item.get("uri"),
            "issuer": item.get("issuer") or "DigiLocker Issuer",
        }
        for item in items
        if item.get("uri")
    ]


async def fetch_and_verify_document(
    session_id: str,
    session_data: dict[str, Any],
    doc_type: str = "ADHAR",
    uri: str | None = None,
) -> dict[str, Any]:
    """
    Fetch issuer XML from DigiLocker (Live or Sandbox), verify cryptographic signature,
    extract fields (+ <Pht> portrait if present), and consume token if single-shot is configured.
    """
    tok = _cache_get(f"dl_token:{session_id}")
    if not tok:
        raise ValueError("DigiLocker session is not connected or has expired")

    cfg = get_digilocker_config()
    pinned = cfg.get("issuer_cert_pem", "")

    if tok.get("mode") == "sandbox":
        grant = tok.get("grant") or {}
        effective_type = (doc_type or grant.get("doc_type") or "ADHAR").upper()
        xml_bytes, parsed_kind = _build_sandbox_document({**grant, "doc_type": effective_type}, session_data)
        if parsed_kind == "PANCR":
            parsed = parse_pan_xml(xml_bytes, pinned_cert_pem="")
        else:
            parsed = parse_eaadhaar_xml(xml_bytes, pinned_cert_pem="")
        parsed["sandbox"] = True
        parsed["doc_code"] = parsed_kind
        return parsed

    headers = {"Authorization": f"Bearer {tok['access_token']}"}
    norm_type = (doc_type or "ADHAR").upper()
    async with httpx.AsyncClient(timeout=20.0) as client:
        if norm_type == "ADHAR" and not uri:
            resp = await client.get(cfg["eaadhaar_url"], headers=headers)
        else:
            if not uri:
                raise ValueError("Document URI is required for non-Aadhaar issued DigiLocker files")
            resp = await client.get(f"{cfg['file_url_prefix']}/{uri}", headers=headers)

        if resp.status_code >= 400:
            raise RuntimeError(f"DigiLocker document fetch failed ({resp.status_code})")
        xml_bytes = resp.content

    if norm_type == "PANCR":
        parsed = parse_pan_xml(xml_bytes, pinned_cert_pem=pinned)
    else:
        parsed = parse_eaadhaar_xml(xml_bytes, pinned_cert_pem=pinned)
    parsed["sandbox"] = False
    parsed["doc_code"] = norm_type
    return parsed


# ---------------------------------------------------------------
# CROSS-CHECK ENGINE (OCR vs. Issuer Record + Declared Name)
# ---------------------------------------------------------------
def _normalize_id_type(val: str | None) -> str:
    s = (val or "").lower()
    if "aadhaar" in s or "adhar" in s or "uidai" in s:
        return "aadhaar"
    if "pan" in s:
        return "pan"
    if "driving" in s or "dl" in s or "drv" in s:
        return "driving_licence"
    if "passport" in s:
        return "passport"
    if "voter" in s or "epic" in s:
        return "voter_id"
    return re.sub(r"[^a-z0-9]", "", s)


def _normalize_dob(val: str | None) -> str:
    s = (val or "").strip()
    if not s:
        return ""
    for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d", "%Y/%m/%d", "%d.%m.%Y"):
        try:
            return datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    m_year = re.match(r"^(19|20)\d{2}$", s)
    if m_year:
        return f"YEAR:{s}"
    return s


def _names_match_level(name_a: str | None, name_b: str | None) -> str:
    """Return 'MATCHED' | 'PARTIAL' | 'MISMATCH' | 'SKIPPED'."""
    ca = re.sub(r"[^a-z0-9 ]", " ", (name_a or "").lower()).strip()
    cb = re.sub(r"[^a-z0-9 ]", " ", (name_b or "").lower()).strip()
    if len(ca) < 3 or len(cb) < 3:
        return "SKIPPED"
    if ca == cb:
        return "MATCHED"

    wa = [w for w in ca.split() if len(w) >= 3]
    wb = [w for w in cb.split() if len(w) >= 3]
    if wa and wb:
        shared = set(wa) & set(wb)
        if len(shared) == len(wa) or len(shared) == len(wb):
            return "MATCHED"
        if shared:
            return "PARTIAL"
        for x in wa:
            for y in wb:
                if SequenceMatcher(None, x, y).ratio() >= 0.78:
                    return "PARTIAL"
    ratio = SequenceMatcher(None, ca, cb).ratio()
    if ratio >= 0.85:
        return "MATCHED"
    if ratio >= 0.65:
        return "PARTIAL"
    return "MISMATCH"


def crosscheck_document_fields(
    dl_fields: dict[str, Any],
    ocr_fields: dict[str, Any] | None = None,
    declared_name: str = "",
    signature_valid: bool = True,
) -> dict[str, Any]:
    """
    Cross-check DigiLocker issuer-verified record against uploaded OCR fields
    (if uploaded) and the Step 1 declared applicant name.
    """
    mismatched_fields: list[str] = []
    warnings: list[str] = []
    field_comparison: dict[str, dict[str, Any]] = {}

    if not signature_valid:
        return {
            "status": "MISMATCH",
            "issuer_verified": False,
            "signature_valid": False,
            "mismatched_fields": ["xml_signature"],
            "warnings": ["DigiLocker XML digital signature failed verification"],
            "field_comparison": {},
        }

    # Cross-check Step 1 declared applicant name vs DigiLocker issuer name
    decl_level = _names_match_level(declared_name, dl_fields.get("name"))
    if decl_level == "MISMATCH":
        mismatched_fields.append("declared_name")
        warnings.append(
            f"Declared name ('{declared_name}') conflicts with DigiLocker issuer name ('{dl_fields.get('name')}')"
        )

    has_ocr = bool(ocr_fields and (ocr_fields.get("id_number") or ocr_fields.get("name") or ocr_fields.get("dob")))
    if not has_ocr:
        status = "MISMATCH" if mismatched_fields else "DIRECT_ISSUER_ONLY"
        return {
            "status": status,
            "issuer_verified": not bool(mismatched_fields),
            "signature_valid": True,
            "mismatched_fields": mismatched_fields,
            "warnings": warnings,
            "field_comparison": {
                "name": {"ocr": None, "issuer": dl_fields.get("name"), "match": decl_level != "MISMATCH"},
                "dob": {"ocr": None, "issuer": dl_fields.get("dob"), "match": True},
                "id_number": {"ocr": None, "issuer": dl_fields.get("id_number"), "match": True},
                "id_type": {"ocr": None, "issuer": dl_fields.get("id_type"), "match": True},
            },
        }

    # 1. ID Type comparison
    ocr_type = _normalize_id_type(ocr_fields.get("id_type"))
    dl_type = _normalize_id_type(dl_fields.get("id_type"))
    type_match = (not ocr_type or not dl_type or ocr_type == dl_type)
    field_comparison["id_type"] = {
        "ocr": ocr_fields.get("id_type"),
        "issuer": dl_fields.get("id_type"),
        "match": type_match,
    }
    if not type_match:
        mismatched_fields.append("id_type")
        warnings.append(
            f"Uploaded card type ('{ocr_fields.get('id_type')}') does not match DigiLocker document ('{dl_fields.get('id_type')}')"
        )

    # 2. ID Number comparison (last-4 digits for Aadhaar since DigiLocker masks first 8; exact for others)
    ocr_num = re.sub(r"[^A-Z0-9]", "", str(ocr_fields.get("id_number") or "").upper())
    dl_num = re.sub(r"[^A-Z0-9]", "", str(dl_fields.get("id_number") or "").upper())
    if ocr_num and dl_num:
        if dl_type == "aadhaar" or ocr_type == "aadhaar":
            ocr_d = re.sub(r"\D", "", ocr_num)
            dl_d = re.sub(r"\D", "", dl_num)
            num_match = (len(ocr_d) >= 4 and len(dl_d) >= 4 and ocr_d[-4:] == dl_d[-4:])
        else:
            num_match = (ocr_num == dl_num)
    else:
        num_match = True

    field_comparison["id_number"] = {
        "ocr": ocr_fields.get("id_number"),
        "issuer": dl_fields.get("id_number"),
        "match": num_match,
    }
    if not num_match:
        mismatched_fields.append("id_number")
        warnings.append(
            f"Uploaded ID number ('{ocr_fields.get('id_number')}') differs from DigiLocker record ('{dl_fields.get('id_number')}')"
        )

    # 3. Name comparison (OCR vs Issuer)
    name_level = _names_match_level(ocr_fields.get("name"), dl_fields.get("name"))
    name_match = name_level in ("MATCHED", "PARTIAL", "SKIPPED")
    field_comparison["name"] = {
        "ocr": ocr_fields.get("name"),
        "issuer": dl_fields.get("name"),
        "match": name_match,
    }
    if name_level == "MISMATCH":
        mismatched_fields.append("name")
        warnings.append(
            f"OCR name ('{ocr_fields.get('name')}') differs from DigiLocker issuer record ('{dl_fields.get('name')}')"
        )
    elif name_level == "PARTIAL":
        warnings.append("Minor spelling/initial variance between OCR name and DigiLocker record")

    # 4. DOB comparison
    ocr_dob = _normalize_dob(ocr_fields.get("dob"))
    dl_dob = _normalize_dob(dl_fields.get("dob"))
    if ocr_dob and dl_dob:
        if ocr_dob.startswith("YEAR:") or dl_dob.startswith("YEAR:"):
            dob_match = ocr_dob[-4:] == dl_dob[-4:]
        else:
            dob_match = ocr_dob == dl_dob
    else:
        dob_match = True

    field_comparison["dob"] = {
        "ocr": ocr_fields.get("dob"),
        "issuer": dl_fields.get("dob"),
        "match": dob_match,
    }
    if not dob_match:
        mismatched_fields.append("dob")
        warnings.append(
            f"Uploaded DOB ('{ocr_fields.get('dob')}') conflicts with DigiLocker issuer DOB ('{dl_fields.get('dob')}')"
        )

    if mismatched_fields:
        status = "MISMATCH"
    elif name_level == "PARTIAL":
        status = "PARTIAL_MATCH"
    else:
        status = "MATCHED"

    return {
        "status": status,
        "issuer_verified": not bool(mismatched_fields),
        "signature_valid": True,
        "mismatched_fields": mismatched_fields,
        "warnings": warnings,
        "field_comparison": field_comparison,
    }


# ---------------------------------------------------------------
# SANDBOX OAUTH CONSENT HTML PAGE (Served in OAuth Popup)
# ---------------------------------------------------------------
def render_sandbox_oauth_html(state: str, session_data: dict[str, Any], submit_action: str) -> str:
    safe_state = html.escape(state)
    default_name = html.escape(
        (session_data.get("id_fields") or {}).get("name")
        or session_data.get("applicant_name")
        or "Aarav Sharma"
    )
    raw_dob = (session_data.get("id_fields") or {}).get("dob") or "15/08/1998"
    norm_dob = _normalize_dob(raw_dob)
    if re.match(r"^\d{4}-\d{2}-\d{2}$", norm_dob):
        default_dob = norm_dob
    elif norm_dob.startswith("YEAR:"):
        default_dob = f"{norm_dob[5:]}-01-01"
    else:
        default_dob = "1998-08-15"
    default_id = html.escape((session_data.get("id_fields") or {}).get("id_number") or "XXXX-XXXX-4821")

    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>DigiLocker Sandbox Simulator — PehchaanAI</title>
  <style>
    body {{ font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; background: linear-gradient(155deg, #F6F4FF 0%, #E7DFFE 50%, #D9CEFD 100%); color: #1E1342; margin: 0; padding: 24px; min-height: 100vh; box-sizing: border-box; }}
    .box {{ max-width: 480px; margin: 0 auto; background: rgba(255,255,255,0.95); border: 1px solid #DFD6FA; border-radius: 12px; padding: 22px; box-shadow: 0 12px 32px rgba(91, 33, 182, 0.14); }}
    .tag {{ display: inline-block; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; background: #EFEAFF; color: #5B21B6; border: 1px solid #CBB9FC; margin-bottom: 10px; }}
    h1 {{ font-size: 20px; font-weight: 600; margin: 0 0 6px; color: #1E1342; }}
    p {{ font-size: 13px; color: #4C436B; margin: 0 0 16px; line-height: 1.5; }}
    label {{ display: block; font-size: 12.5px; font-weight: 500; color: #4C436B; margin-bottom: 5px; margin-top: 12px; }}
    input, select {{ width: 100%; box-sizing: border-box; padding: 9px 11px; border-radius: 8px; border: 1px solid #CBBDF2; background: #FFFFFF; color: #1E1342; font-size: 14px; font-family: inherit; accent-color: #6D28D9; }}
    input:focus, select:focus {{ outline: none; border-color: #6D28D9; box-shadow: 0 0 0 3px rgba(109, 40, 217, 0.16); }}
    .btn-row {{ display: flex; gap: 10px; margin-top: 18px; }}
    button {{ flex: 1; height: 40px; border-radius: 8px; border: 1px solid transparent; font-size: 14px; font-weight: 600; cursor: pointer; font-family: inherit; }}
    .btn-primary {{ background: linear-gradient(135deg, #5B21E0 0%, #7C3AED 100%); color: #FFFFFF; }}
    .btn-primary:hover {{ background: linear-gradient(135deg, #4C1D95 0%, #6D28D9 100%); }}
    .btn-secondary {{ background: #FFFFFF; color: #1E1342; border-color: #CBBDF2; }}
  </style>
</head>
<body>
  <div class="box">
    <span class="tag">DIGILOCKER SANDBOX SIMULATOR · RSA-SHA256 XMLDSig</span>
    <h1>Authorize PehchaanAI</h1>
    <p>Simulated DigiLocker OAuth 2.0 consent screen. Choose a government document and test scenario below.</p>
    <form method="POST" action="{html.escape(submit_action)}" enctype="multipart/form-data">
      <input type="hidden" name="state" value="{safe_state}" />
      <label for="doc_type">Document to Fetch</label>
      <select id="doc_type" name="doc_type">
        <option value="ADHAR">Aadhaar e-KYC XML (UIDAI)</option>
        <option value="PANCR">PAN Verification Record (Income Tax)</option>
      </select>
      <label for="scenario">Verification Scenario</label>
      <select id="scenario" name="scenario">
        <option value="match">Genuine Issuer Record (Valid Signature + Matching Fields)</option>
        <option value="mismatch">Forged Card Test (Conflicting DOB &amp; ID Digits)</option>
        <option value="tamper_sig">Tampered XML Test (Broken RSA Digital Signature)</option>
      </select>
      <label for="custom_name">Issuer Name</label>
      <input id="custom_name" name="custom_name" value="{default_name}" />
      <label for="custom_dob">Issuer Date of Birth</label>
      <input id="custom_dob" name="custom_dob" type="date" max="9999-12-31" value="{html.escape(default_dob)}" />
      <label for="custom_id_number">Issuer ID Number</label>
      <input id="custom_id_number" name="custom_id_number" value="{default_id}" />
      <label for="portrait_file">Optional Embedded Portrait (&lt;Pht&gt; JPG/PNG for Direct Aadhaar Match)</label>
      <input id="portrait_file" type="file" name="portrait_file" accept="image/jpeg,image/png" />
      <div class="btn-row">
        <button type="button" class="btn-secondary" onclick="window.close()">Deny</button>
        <button type="submit" class="btn-primary">Approve &amp; Fetch</button>
      </div>
    </form>
  </div>
</body>
</html>"""
