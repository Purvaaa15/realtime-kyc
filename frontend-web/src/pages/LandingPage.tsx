// src/pages/LandingPage.tsx
import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ShieldCheck,
  ScanFace,
  FileCheck2,
  Lock,
  Bot,
  BarChart3,
  ArrowRight,
  Search,
  CheckCircle2,
  Layers,
} from "lucide-react";

const PIPELINE_STEPS = [
  {
    num: "01",
    title: "Biometric Consent & Session Init",
    desc: "Explicit DPDP camera/biometric consent recorded in PostgreSQL with purpose & Redis TTL.",
  },
  {
    num: "02",
    title: "Real-Time FaceMesh & Blink Liveness",
    desc: "WebSocket 468-point facial landmark streaming + Eye Aspect Ratio (EAR) blink detection.",
  },
  {
    num: "03",
    title: "Multi-Layer Anti-Spoofing Defense",
    desc: "Laplacian sharpness, FFT frequency spectrum, LBP texture entropy, and bezel edge checks.",
  },
  {
    num: "04",
    title: "DigiLocker Fetch, OCR & Checksums",
    desc: "OAuth 2.0 XMLDSig issuer verification, Tesseract + PyMuPDF OCR, and Aadhaar Verhoeff / PAN validation.",
  },
  {
    num: "05",
    title: "Face Match, Fraud Engine & Vault",
    desc: "128-d cross-domain match, 0–100 Unified Fraud Score, XAI verdict, and Fernet encrypted vault.",
  },
];

const FEATURES = [
  {
    icon: ScanFace,
    title: "In-Session Real-Time Liveness",
    desc: "Verifies physical presence during the live stream via WebSockets rather than delaying review hours later.",
  },
  {
    icon: FileCheck2,
    title: "DigiLocker & Multi-ID Intelligence",
    desc: "Fetches issuer-signed Aadhaar/PAN via DigiLocker OAuth 2.0 and cross-checks OCR uploads against issuer records.",
  },
  {
    icon: BarChart3,
    title: "Unified Fraud Risk Engine (0–100)",
    desc: "Combines face match confidence, spoof margin, document integrity, and DB history/velocity signals.",
  },
  {
    icon: Lock,
    title: "Encrypted Vault & DPDP Controls",
    desc: "ID & selfie photos are encrypted at rest with Fernet (AES-128-CBC + HMAC-SHA256) with retention purging and erasure.",
  },
  {
    icon: Bot,
    title: "Explainable & Hybrid Agentic AI",
    desc: "Plain-English verdict reasons for users, AI triage briefs for reviewers, and a grounded RAG support assistant.",
  },
  {
    icon: ShieldCheck,
    title: "Role-Based Compliance Operations",
    desc: "Dedicated Reviewer Portal with analytics, audit-logged decryption, Approve/Escalate/Reject, and CSV/JSON exports.",
  },
];

const SUPPORTED_DOCS = [
  "Aadhaar Card (Verhoeff Checksum)",
  "PAN Card (Format + Entity Validation)",
  "Driving Licence",
  "Indian Passport",
  "Voter ID (EPIC)",
  "Institutional ID",
  "PDF & Photo Uploads",
];

const QUICK_VERIFY_CHIPS = [
  "Aadhaar e-KYC XML",
  "PAN Card Record",
  "Driving Licence",
  "Indian Passport",
  "Voter ID (EPIC)",
];

export const LandingPage: React.FC = () => {
  const navigate = useNavigate();
  const [quickRef, setQuickRef] = useState("");

  const handleQuickLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickRef.trim();
    if (trimmed) {
      navigate(`/status?ref=${encodeURIComponent(trimmed)}`);
    } else {
      navigate("/status");
    }
  };

  return (
    <div className="page-container">
      {/* Executive Overview & Pipeline Split */}
      <section className="hero-grid">
        <div className="card hero-card">
          <div>
            <div className="hero-eyebrow">
              <Layers size={13} /> Enterprise Identity &amp; Fraud Intelligence · DigiLocker Ready
            </div>
            <h1 className="hero-title">
              Verify Identities Live — Not Hours After Onboarding
            </h1>
            <p className="hero-subtitle">
              <strong>PehchaanAI</strong> unifies real-time webcam liveness, tri-factor anti-spoofing,
              DigiLocker issuer verification &amp; OCR cross-check, 128-D face matching, and an explainable
              fraud risk engine inside one auditable pipeline.
            </p>

            <form className="hero-search-pill" onSubmit={handleQuickLookup}>
              <Search size={16} color="var(--text-muted)" style={{ flexShrink: 0 }} />
              <input
                className="hero-search-input"
                placeholder="Track verification by Tracking Code (e.g. KYC-9772548D) or UUID..."
                value={quickRef}
                onChange={(e) => setQuickRef(e.target.value)}
              />
              <button type="submit" className="btn btn-primary btn-sm" style={{ borderRadius: 999, padding: "0 16px" }}>
                Track Status
              </button>
            </form>

            <div className="quick-doc-row">
              {QUICK_VERIFY_CHIPS.map((chip) => (
                <Link key={chip} to="/verify" className="quick-doc-chip">
                  <FileCheck2 size={13} color="var(--brand-ink)" />
                  <span>{chip}</span>
                </Link>
              ))}
            </div>

            <div className="hero-actions">
              <Link to="/verify" className="btn btn-primary">
                Start Live KYC Verification <ArrowRight size={16} />
              </Link>
              <Link to="/dashboard" className="btn btn-secondary">
                Reviewer Portal
              </Link>
            </div>
          </div>

          <div className="hero-guarantees">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <CheckCircle2 size={15} color="var(--success)" /> AES-128 Fernet Encrypted Vault
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <CheckCircle2 size={15} color="var(--success)" /> Immutable Audit Trail
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <CheckCircle2 size={15} color="var(--success)" /> Explicit Consent &amp; Erasure
            </span>
          </div>
        </div>

        <div className="card">
          <div className="card-header-row">
            <span className="card-heading">5-Stage Real-Time AI Pipeline</span>
            <span className="badge badge-info">FastAPI + React</span>
          </div>
          <div className="pipeline-list">
            {PIPELINE_STEPS.map((s) => (
              <div className="pipeline-row" key={s.num}>
                <div className="pipeline-step-num">{s.num}</div>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>{s.title}</div>
                  <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 2 }}>{s.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Capabilities Grid */}
      <section>
        <div style={{ marginBottom: 14 }}>
          <h2 className="section-heading">Full-Stack RegTech Platform Capabilities</h2>
          <p style={{ fontSize: 14, color: "var(--text-secondary)", marginTop: 3 }}>
            Engineered for transparent verification, human-in-the-loop compliance reviews, and privacy at rest.
          </p>
        </div>

        <div className="features-grid">
          {FEATURES.map((f) => {
            const Icon = f.icon;
            return (
              <div className="card" key={f.title}>
                <div className="feature-icon">
                  <Icon size={19} />
                </div>
                <h3 className="card-heading" style={{ marginBottom: 6 }}>{f.title}</h3>
                <p style={{ fontSize: 14, color: "var(--text-secondary)", lineHeight: 1.55 }}>{f.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Supported IDs & Academic Honesty Notice */}
      <section className="card" style={{ marginTop: 20 }}>
        <h3 className="card-heading" style={{ marginBottom: 4 }}>
          Supported Identity Documents &amp; Format Checks
        </h3>
        <div className="docs-strip">
          {SUPPORTED_DOCS.map((doc) => (
            <span className="badge badge-muted" key={doc}>
              {doc}
            </span>
          ))}
        </div>
        <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 14, lineHeight: 1.55 }}>
          Academic Prototype Notice: Anti-spoofing and face matching use calibrated heuristic computer-vision
          thresholds evaluated on sample genuine pairs rather than a commercial deepfake neural network or
          large-scale impostor benchmark. Borderline cases automatically route to the Compliance Reviewer Portal.
        </p>
      </section>
    </div>
  );
};
