// src/pages/VerifyPage.tsx
// 4-Step Guided Real-Time KYC Wizard with 7-Stage Pipeline Sequence Tracker:
//   Step 1: Applicant Metadata & DPDP Biometric Consent
//   Step 2: Live Camera Stream + MediaPipe Landmark Mesh + Blink Liveness + Anti-Spoof Progress + Retry
//   Step 3: Multi-Document ID Drag-and-Drop / Rear Camera Capture + OCR Preview + Validation Pill
//   Step 4: Verdict Receipt + Fraud Risk Assessment + XAI Coach + Printable Certificate
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ShieldAlert,
  CheckCircle2,
  Camera,
  UploadCloud,
  ScanFace,
  Printer,
  RotateCcw,
  FileText,
  Sparkles,
  Search,
  RefreshCw,
  Clock,
  Activity,
  AlertTriangle,
  CircleDot,
  ShieldCheck,
  ExternalLink,
} from "lucide-react";
import { apiRequest, getWebSocketUrl } from "../api/client";
import { useAuth } from "../context/AuthContext";
import type {
  CrossCheckResult,
  DigiLockerFetchResponse,
  DigiLockerInitResponse,
  DigiLockerIssuedDoc,
  ExtractedIdFields,
  LandmarkPoint,
  LivenessStatus,
  MatchFaceResponse,
  ScanIdResponse,
  SpoofStatus,
  UserExplainResponse,
  WsFrameResponse,
} from "../types/kyc";

type WizardStep = "consent" | "liveness" | "upload" | "result";
type StageStatus = "not_started" | "processing" | "completed" | "failed" | "review";

interface PipelineStage {
  id: string;
  label: string;
  status: StageStatus;
  detail: string;
}

interface TelemetryEvent {
  id: number;
  time: string;
  label: string;
  tone: "info" | "ok" | "warn";
}

const PURPOSES = [
  "Digital Banking Onboarding",
  "Fintech Wallet Activation",
  "Campus / Institutional Verification",
  "Telecom SIM KYC",
  "Vendor Compliance Onboarding",
];

const STAGE_TEXT: Record<StageStatus, string> = {
  not_started: "Not Started",
  processing: "Processing",
  completed: "Completed",
  failed: "Failed",
  review: "Requires Review",
};

export const VerifyPage: React.FC = () => {
  const { user, setActiveSessionId } = useAuth();

  const [step, setStep] = useState<WizardStep>("consent");
  const [fullName, setFullName] = useState(user?.full_name || "");
  const [email, setEmail] = useState(user?.email || "");
  const [purpose, setPurpose] = useState(PURPOSES[0]);
  const [consentChecked, setConsentChecked] = useState(false);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [trackingCode, setTrackingCode] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [statusBanner, setStatusBanner] = useState<string>("Review biometric consent to begin.");
  const [busy, setBusy] = useState(false);

  // Live telemetry & stream status
  const [wsState, setWsState] = useState<"idle" | "connecting" | "connected" | "done" | "error">("idle");
  const [faceFound, setFaceFound] = useState(false);
  const [liveness, setLiveness] = useState<LivenessStatus>({
    liveness_passed: false,
    blink_count: 0,
    blinks_required: 2,
    message: "Align your face in the camera frame",
  });
  const [spoof, setSpoof] = useState<SpoofStatus | null>(null);
  const [events, setEvents] = useState<TelemetryEvent[]>([]);

  // Document scan & drag-and-drop state
  const [docMethod, setDocMethod] = useState<"digilocker" | "upload">("digilocker");
  const [scannedFields, setScannedFields] = useState<ExtractedIdFields | null>(null);
  const [selectedFilename, setSelectedFilename] = useState<string>("");
  const [previewUrl, setPreviewUrl] = useState<string>("");
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [lastUploadedFile, setLastUploadedFile] = useState<File | null>(null);
  const [pdfPassword, setPdfPassword] = useState<string>("");
  const [pdfNeedsPassword, setPdfNeedsPassword] = useState<boolean>(false);

  // DigiLocker OAuth & Cross-Check state
  const [dlConnecting, setDlConnecting] = useState(false);
  const [dlConnected, setDlConnected] = useState(false);
  const [dlDocs, setDlDocs] = useState<DigiLockerIssuedDoc[]>([]);
  const [dlResult, setDlResult] = useState<DigiLockerFetchResponse | null>(null);
  const [ocrCrossCheck, setOcrCrossCheck] = useState<CrossCheckResult | null>(null);

  // Final result & AI explanation
  const [matchResult, setMatchResult] = useState<MatchFaceResponse | null>(null);
  const [aiExplain, setAiExplain] = useState<UserExplainResponse | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const intervalRef = useRef<number | null>(null);
  const livenessClearedRef = useRef<boolean>(false);
  const lastLogRef = useRef<string>("");

  const pushEvent = (label: string, tone: "info" | "ok" | "warn" = "info") => {
    if (lastLogRef.current === label) return;
    lastLogRef.current = label;
    const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    setEvents((prev) => [{ id: Date.now() + Math.random(), time, label, tone }, ...prev].slice(0, 12));
  };

  useEffect(() => {
    if (user && !fullName) setFullName(user.full_name);
    if (user && !email) setEmail(user.email);
  }, [user]);

  const stopMediaAndSocket = () => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopMediaAndSocket();
      setActiveSessionId(null);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, []);

  const drawLandmarks = (landmarks: LandmarkPoint[], imgWidth: number, imgHeight: number) => {
    const canvas = overlayRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!landmarks.length || !imgWidth || !imgHeight) return;

    const sx = canvas.width / imgWidth;
    const sy = canvas.height / imgHeight;
    ctx.fillStyle = "rgba(139, 92, 246, 0.92)";
    for (const pt of landmarks) {
      ctx.beginPath();
      ctx.arc(pt.x * sx, pt.y * sy, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const attachCameraAndWebSocket = async (targetSessionId: string) => {
    stopMediaAndSocket();
    livenessClearedRef.current = false;
    setErrorMsg("");
    setWsState("connecting");
    setStatusBanner("Requesting camera permission...");
    pushEvent("Camera initialization requested");

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
      audio: false,
    });
    streamRef.current = stream;

    for (let i = 0; i < 20 && !videoRef.current; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const videoEl = videoRef.current;
    if (!videoEl) throw new Error("Camera preview element unavailable");

    videoEl.srcObject = stream;
    await new Promise<void>((resolve) => {
      videoEl.onloadedmetadata = () => {
        videoEl.play().catch(() => {});
        resolve();
      };
    });

    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 480;
    if (overlayRef.current) {
      overlayRef.current.width = vw;
      overlayRef.current.height = vh;
    }
    if (!captureCanvasRef.current) {
      captureCanvasRef.current = document.createElement("canvas");
    }
    captureCanvasRef.current.width = vw;
    captureCanvasRef.current.height = vh;

    const ws = new WebSocket(getWebSocketUrl(targetSessionId));
    wsRef.current = ws;

    ws.onopen = () => {
      setWsState("connected");
      setStatusBanner("Camera live — look forward and blink naturally twice.");
      pushEvent("WebSocket stream connected", "ok");
      intervalRef.current = window.setInterval(() => {
        if (
          !wsRef.current ||
          wsRef.current.readyState !== WebSocket.OPEN ||
          !videoRef.current ||
          !captureCanvasRef.current ||
          livenessClearedRef.current
        ) {
          return;
        }
        const ctx = captureCanvasRef.current.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(videoRef.current, 0, 0, captureCanvasRef.current.width, captureCanvasRef.current.height);
        const b64 = captureCanvasRef.current.toDataURL("image/jpeg", 0.85);
        wsRef.current.send(JSON.stringify({ type: "frame", data: b64 }));
      }, 500);
    };

    ws.onmessage = (event) => {
      const data: WsFrameResponse = JSON.parse(event.data);
      if (data.error) {
        setErrorMsg(data.error);
        pushEvent(`Stream warning: ${data.error}`, "warn");
        return;
      }
      setFaceFound(Boolean(data.face_found));
      if (data.spoof) {
        setSpoof(data.spoof);
        if (!data.spoof.is_live) {
          pushEvent(`Anti-spoofing alert (${data.spoof.spoof_score})`, "warn");
        }
      }

      if (data.face_found) {
        drawLandmarks(data.landmarks || [], data.width || vw, data.height || vh);
        setLiveness(data.liveness);
        setStatusBanner(data.liveness.message);
        pushEvent("468-point facial landmark mesh locked", "ok");

        if (data.liveness.liveness_passed && !livenessClearedRef.current) {
          livenessClearedRef.current = true;
          setWsState("done");
          setStatusBanner("Liveness passed! Upload your ID document.");
          pushEvent("Liveness verification confirmed", "ok");
          if (intervalRef.current !== null) {
            window.clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
          if (wsRef.current) {
            wsRef.current.close();
            wsRef.current = null;
          }
          const ctx = overlayRef.current?.getContext("2d");
          if (ctx && overlayRef.current) ctx.clearRect(0, 0, overlayRef.current.width, overlayRef.current.height);
          setStep("upload");
        }
      } else {
        const ctx = overlayRef.current?.getContext("2d");
        if (ctx && overlayRef.current) ctx.clearRect(0, 0, overlayRef.current.width, overlayRef.current.height);
        setStatusBanner("No face detected — center your face inside the frame.");
      }
    };

    ws.onerror = () => {
      setWsState("error");
      setErrorMsg("WebSocket stream interrupted. Ensure FastAPI is running and click Retry Camera.");
      pushEvent("WebSocket stream interrupted", "warn");
    };
  };

  const startLiveSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    if (!fullName.trim()) {
      setErrorMsg("Please enter your full name as printed on your ID document.");
      return;
    }
    if (!consentChecked) {
      setErrorMsg("Please read and accept the biometric consent disclosure to proceed.");
      return;
    }

    setBusy(true);
    try {
      const started = await apiRequest<{ session_id: string; tracking_code: string }>("/session/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          applicant_name: fullName.trim(),
          applicant_email: email.trim() || null,
          purpose,
          consent_given: true,
        }),
      });

      setSessionId(started.session_id);
      setTrackingCode(started.tracking_code);
      setActiveSessionId(started.session_id);
      setEvents([]);
      lastLogRef.current = "";
      pushEvent(`Session ${started.tracking_code} initialized`, "ok");
      setStep("liveness");

      await attachCameraAndWebSocket(started.session_id);
    } catch (err) {
      setWsState("error");
      setErrorMsg(
        `${(err as Error).message || "Could not start live verification."} Check camera permissions and click Retry Camera.`
      );
    } finally {
      setBusy(false);
    }
  };

  const retryCamera = async () => {
    if (!sessionId || busy) return;
    setBusy(true);
    try {
      await attachCameraAndWebSocket(sessionId);
    } catch (err) {
      setWsState("error");
      setErrorMsg((err as Error).message || "Camera access failed. Check browser permissions.");
    } finally {
      setBusy(false);
    }
  };

  const handleIdUpload = async (file: File, explicitPassword?: string) => {
    if (!sessionId) return;
    const ext = file.name.toLowerCase().split(".").pop() || "";
    if (!["jpg", "jpeg", "png", "pdf"].includes(ext)) {
      setErrorMsg("Unsupported file type — please upload a JPG, PNG, or PDF ID document.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setErrorMsg("File too large — maximum allowed size is 10 MB.");
      return;
    }

    setErrorMsg("");
    setBusy(true);
    setLastUploadedFile(file);
    setSelectedFilename(file.name);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (file.type.startsWith("image/")) {
      setPreviewUrl(URL.createObjectURL(file));
    } else {
      setPreviewUrl("");
    }
    setStatusBanner("Running OCR extraction and cryptographic validation...");
    pushEvent(`Uploading ${file.name} for OCR scan`);

    try {
      const formData = new FormData();
      formData.append("frame", file, file.name);
      formData.append("session_id", sessionId);
      const pwToSend = explicitPassword !== undefined ? explicitPassword : pdfPassword;
      if (pwToSend.trim()) {
        formData.append("pdf_password", pwToSend.trim());
      }

      const res = await apiRequest<ScanIdResponse>("/scan-id", {
        method: "POST",
        body: formData,
      });

      if (!res.success || !res.fields) {
        const msg = res.error || "Could not extract clear text from the document. Try a sharper flat image.";
        setPdfNeedsPassword(msg.toLowerCase().includes("password-protected"));
        setErrorMsg(msg);
        setScannedFields(null);
        pushEvent("ID OCR extraction failed", "warn");
      } else {
        setPdfNeedsPassword(false);
        setScannedFields(res.fields);
        if (res.crosscheck) {
          setOcrCrossCheck(res.crosscheck);
          pushEvent(
            res.crosscheck.status === "MISMATCH"
              ? "Cross-check conflict with DigiLocker record"
              : "Upload OCR cross-checked against DigiLocker",
            res.crosscheck.status === "MISMATCH" ? "warn" : "ok"
          );
        } else {
          pushEvent(`OCR parsed ${res.fields.id_type || "document"}`, "ok");
        }
        if (dlResult) {
          setDlResult((prev) => (prev ? { ...prev, needs_face_photo_upload: false, has_face_photo: true, crosscheck: res.crosscheck || prev.crosscheck } : prev));
        }
        setStatusBanner("Document scanned! Review details or cross-check with DigiLocker, then capture your selfie.");
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
      pushEvent(`OCR error: ${(err as Error).message}`, "warn");
    } finally {
      setBusy(false);
    }
  };

  const fetchDigiLockerDoc = async (docType = "ADHAR", uri?: string, mode: "direct" | "crosscheck" | "auto" = "auto") => {
    if (!sessionId) return;
    setErrorMsg("");
    setBusy(true);
    pushEvent(`Fetching ${docType} record from DigiLocker`);
    try {
      const fetched = await apiRequest<DigiLockerFetchResponse>("/api/digilocker/fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, doc_type: docType, uri, mode }),
      });
      setDlResult(fetched);
      setOcrCrossCheck(fetched.crosscheck);
      setStatusBanner(
        fetched.crosscheck.status === "MISMATCH"
          ? "Cross-check warning: uploaded document conflicts with DigiLocker issuer record."
          : fetched.needs_face_photo_upload
          ? "DigiLocker verified! Upload an ID photo below for 128-D face matching."
          : "DigiLocker issuer record verified! Ready for live face match."
      );
      pushEvent(
        fetched.signature_valid && fetched.crosscheck.status !== "MISMATCH"
          ? `DigiLocker ${fetched.doc_code} verified (${fetched.crosscheck.status})`
          : `DigiLocker check flagged: ${fetched.crosscheck.status}`,
        fetched.signature_valid && fetched.crosscheck.status !== "MISMATCH" ? "ok" : "warn"
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
      pushEvent(`DigiLocker error: ${(err as Error).message}`, "warn");
    } finally {
      setBusy(false);
    }
  };

  const loadDigiLockerIssued = async (preferredDocType?: string) => {
    if (!sessionId) return;
    try {
      const list = await apiRequest<{ documents: DigiLockerIssuedDoc[] }>(
        `/api/digilocker/issued?session_id=${encodeURIComponent(sessionId)}`
      );
      setDlDocs(list.documents || []);
      const picked =
        list.documents?.find((d) => d.type === preferredDocType) ||
        list.documents?.find((d) => d.selected) ||
        list.documents?.[0];
      if (picked) {
        await fetchDigiLockerDoc(picked.type, picked.uri, scannedFields ? "crosscheck" : "direct");
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const startDigiLockerOAuth = async () => {
    if (!sessionId) return;
    setErrorMsg("");
    setDlConnecting(true);
    pushEvent("Starting DigiLocker OAuth 2.0 + PKCE flow");
    try {
      const init = await apiRequest<DigiLockerInitResponse>("/api/digilocker/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      });

      const popup = window.open(
        init.auth_url,
        "pehchaan_digilocker",
        "width=540,height=720,menubar=no,toolbar=no,status=no"
      );
      if (!popup) {
        window.location.href = init.auth_url;
        return;
      }

      const onMessage = async (ev: MessageEvent) => {
        if (ev.origin !== window.location.origin) return;
        const payload = ev.data;
        if (!payload || payload.type !== "PEHCHAAN_DIGILOCKER_CALLBACK") return;
        window.removeEventListener("message", onMessage);
        setDlConnecting(false);
        if (payload.status === "connected") {
          setDlConnected(true);
          pushEvent(`DigiLocker connected (${payload.mode || init.mode})`, "ok");
          await loadDigiLockerIssued(payload.doc_type);
        } else {
          setErrorMsg(payload.error || "DigiLocker authorization cancelled or failed.");
          pushEvent("DigiLocker authorization declined", "warn");
        }
      };

      window.addEventListener("message", onMessage);
      const pollClose = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(pollClose);
          window.setTimeout(() => {
            window.removeEventListener("message", onMessage);
            setDlConnecting(false);
          }, 400);
        }
      }, 500);
    } catch (err) {
      setDlConnecting(false);
      setErrorMsg((err as Error).message);
      pushEvent(`DigiLocker init error: ${(err as Error).message}`, "warn");
    }
  };

  const handleFaceMatch = async () => {
    if (!sessionId || !videoRef.current) return;
    setErrorMsg("");
    setBusy(true);
    setStatusBanner("Capturing live selfie & running Fraud Risk Engine...");
    pushEvent("Executing 128-D face match & fraud scoring");

    try {
      if (!captureCanvasRef.current) {
        captureCanvasRef.current = document.createElement("canvas");
      }
      const canvas = captureCanvasRef.current;
      canvas.width = videoRef.current.videoWidth || 640;
      canvas.height = videoRef.current.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Unable to capture selfie frame");
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
      if (!blob) throw new Error("Selfie encoding failed");

      const formData = new FormData();
      formData.append("frame", blob, "selfie.jpg");
      formData.append("session_id", sessionId);

      const res = await apiRequest<MatchFaceResponse>("/match-face", {
        method: "POST",
        body: formData,
      });

      setMatchResult(res);
      stopMediaAndSocket();
      setStep("result");
      setStatusBanner(res.verdict.message);
      pushEvent(`Final decision: ${res.verdict.verdict}`, res.verdict.verdict === "PASS" ? "ok" : "warn");

      apiRequest<UserExplainResponse>(`/api/ai/session/${sessionId}/explain`)
        .then(setAiExplain)
        .catch(() => {});
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const resetWizard = () => {
    stopMediaAndSocket();
    setSessionId(null);
    setTrackingCode("");
    setActiveSessionId(null);
    setScannedFields(null);
    setDlConnected(false);
    setDlDocs([]);
    setDlResult(null);
    setOcrCrossCheck(null);
    setDocMethod("digilocker");
    setMatchResult(null);
    setAiExplain(null);
    setSpoof(null);
    setFaceFound(false);
    setWsState("idle");
    setErrorMsg("");
    setConsentChecked(false);
    setEvents([]);
    lastLogRef.current = "";
    livenessClearedRef.current = false;
    setStep("consent");
    setStatusBanner("Review biometric consent to begin.");
  };

  // Compute authentic 7-stage verification pipeline status purely from live backend state
  const pipelineStages: PipelineStage[] = useMemo(() => {
    const faceStatus: StageStatus =
      step === "consent"
        ? "not_started"
        : liveness.liveness_passed || faceFound || step === "upload" || step === "result"
        ? "completed"
        : wsState === "error"
        ? "failed"
        : "processing";

    const landmarkStatus: StageStatus =
      step === "consent"
        ? "not_started"
        : liveness.liveness_passed || step === "upload" || step === "result"
        ? "completed"
        : faceFound
        ? "completed"
        : wsState === "connected" || wsState === "connecting"
        ? "processing"
        : wsState === "error"
        ? "failed"
        : "not_started";

    const livenessStatus: StageStatus =
      step === "consent"
        ? "not_started"
        : spoof && !spoof.is_live && !liveness.liveness_passed
        ? "review"
        : liveness.liveness_passed || step === "upload" || step === "result"
        ? "completed"
        : wsState === "error"
        ? "failed"
        : "processing";

    const activeCrossCheck = ocrCrossCheck || dlResult?.crosscheck || null;
    const docReady = Boolean(scannedFields || dlResult);
    const ocrStatus: StageStatus =
      step === "consent" || step === "liveness"
        ? "not_started"
        : docReady
        ? activeCrossCheck?.status === "MISMATCH" || dlResult?.signature_valid === false || scannedFields?.id_valid === false
          ? "review"
          : "completed"
        : busy && step === "upload"
        ? "processing"
        : "not_started";

    const matchStatus: StageStatus = matchResult
      ? matchResult.match.matched
        ? "completed"
        : "failed"
      : busy && docReady
      ? "processing"
      : "not_started";

    const riskStatus: StageStatus = matchResult
      ? matchResult.fraud.risk_level === "HIGH"
        ? "failed"
        : matchResult.fraud.risk_level === "MEDIUM"
        ? "review"
        : "completed"
      : busy && docReady
      ? "processing"
      : "not_started";

    const decisionStatus: StageStatus = matchResult
      ? matchResult.verdict.verdict === "PASS"
        ? "completed"
        : matchResult.verdict.verdict === "REVIEW"
        ? "review"
        : "failed"
      : "not_started";

    return [
      { id: "01", label: "Face Detection", status: faceStatus, detail: STAGE_TEXT[faceStatus] },
      { id: "02", label: "Facial Landmarks", status: landmarkStatus, detail: STAGE_TEXT[landmarkStatus] },
      { id: "03", label: "Liveness Check", status: livenessStatus, detail: STAGE_TEXT[livenessStatus] },
      { id: "04", label: "ID & DigiLocker", status: ocrStatus, detail: dlResult ? (dlResult.signature_valid && activeCrossCheck?.status !== "MISMATCH" ? "Issuer Verified" : "Mismatch Flagged") : STAGE_TEXT[ocrStatus] },
      { id: "05", label: "Face Matching", status: matchStatus, detail: STAGE_TEXT[matchStatus] },
      { id: "06", label: "Risk Assessment", status: riskStatus, detail: STAGE_TEXT[riskStatus] },
      { id: "07", label: "Final Decision", status: decisionStatus, detail: STAGE_TEXT[decisionStatus] },
    ];
  }, [step, faceFound, wsState, liveness.liveness_passed, spoof, scannedFields, dlResult, ocrCrossCheck, busy, matchResult]);

  const stepIndex = { consent: 0, liveness: 1, upload: 2, result: 3 }[step];
  const blinkReq = Math.max(1, liveness.blinks_required ?? 2);
  const blinkPct = liveness.liveness_passed
    ? 100
    : Math.min(100, Math.round(((liveness.blink_count ?? 0) / blinkReq) * 100));
  const spoofPct = spoof ? Math.max(0, Math.min(100, Math.round(spoof.spoof_score * 100))) : 0;

  return (
    <div className="page-container">
      <div className="no-print page-header">
        <div>
          <h1 className="page-title">Guided Video KYC Verification</h1>
          <p className="page-subtitle">{statusBanner}</p>
        </div>
        {trackingCode && (
          <div className="badge badge-info mono">Tracking Code: {trackingCode}</div>
        )}
      </div>

      {/* 4-Step Wizard Navigation */}
      <div className="wizard-stepper no-print">
        {[
          { key: "consent", label: "1. Biometric Consent" },
          { key: "liveness", label: "2. Live Blink & Spoof" },
          { key: "upload", label: "3. DigiLocker & ID Check" },
          { key: "result", label: "4. Verdict & Certificate" },
        ].map((s, idx) => (
          <div
            key={s.key}
            className={`wizard-step ${idx < stepIndex ? "done" : idx === stepIndex ? "active" : ""}`}
          >
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
            <span>{s.label}</span>
          </div>
        ))}
      </div>

      {/* Signature 7-Stage Pipeline Sequence */}
      {step !== "consent" && (
        <div className="pipeline-track-card no-print">
          <div className="pipeline-track-header">
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Activity size={14} color="var(--brand-ink)" /> Real-Time Verification Sequence
            </span>
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-secondary)" }}>
              Live WebSocket &amp; REST Telemetry
            </span>
          </div>
          <div className="pipeline-sequence">
            {pipelineStages.map((st) => (
              <div key={st.id} className={`stage-node ${st.status}`}>
                <div className="stage-node-top">
                  <span className="stage-node-index">{st.id}</span>
                  {st.status === "completed" ? (
                    <CheckCircle2 size={13} color="var(--success)" />
                  ) : st.status === "failed" ? (
                    <ShieldAlert size={13} color="var(--danger)" />
                  ) : st.status === "review" ? (
                    <AlertTriangle size={13} color="var(--warning)" />
                  ) : st.status === "processing" ? (
                    <CircleDot size={13} color="var(--brand-ink)" />
                  ) : (
                    <Clock size={13} color="var(--text-muted)" />
                  )}
                </div>
                <div className="stage-node-name">{st.label}</div>
                <div className="stage-node-state">{st.detail}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="alert alert-error no-print" style={{ marginBottom: 16 }}>
          <ShieldAlert size={18} style={{ flexShrink: 0 }} />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* STEP 1: CONSENT */}
      {step === "consent" && (
        <form className="card page-narrow" style={{ margin: "0 auto" }} onSubmit={startLiveSession}>
          <h2 className="section-heading" style={{ marginBottom: 6 }}>
            Applicant Details &amp; Biometric Processing Consent
          </h2>
          <p style={{ fontSize: 14, color: "var(--text-secondary)", marginBottom: 18 }}>
            Your explicit consent is logged permanently before activating the webcam or storing encrypted evidence.
          </p>

          <div className="grid-2">
            <div className="field-group">
              <label className="field-label" htmlFor="kycFullName">Full Name (as on ID)</label>
              <input
                id="kycFullName"
                className="field-input"
                placeholder="e.g. Aarav Sharma"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="kycEmail">Email (for status &amp; erasure rights)</label>
              <input
                id="kycEmail"
                type="email"
                className="field-input"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="kycPurpose">Verification Purpose</label>
            <select
              id="kycPurpose"
              className="field-select"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
            >
              {PURPOSES.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>

          <div className="card-subtle" style={{ marginBottom: 18 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8, color: "var(--text)" }}>
              DPDP Privacy &amp; Security Disclosure (v1.0-DPDP)
            </div>
            <ul style={{ fontSize: 14, color: "var(--text-secondary)", paddingLeft: 18, display: "flex", flexDirection: "column", gap: 5, lineHeight: 1.55 }}>
              <li>Live video frames are analyzed in memory for facial landmarks, blinks, and spoofing cues.</li>
              <li>Your uploaded ID card and final selfie are encrypted at rest inside the Fernet Vault (AES-128-CBC + HMAC-SHA256).</li>
              <li>Every reviewer inspection is recorded in the audit trail; retention defaults to 30 days and you may erase your biometrics anytime on Track &amp; Privacy.</li>
            </ul>
            <label style={{ display: "flex", alignItems: "flex-start", gap: 10, marginTop: 14, fontSize: 14, fontWeight: 500, cursor: "pointer", color: "var(--text)" }}>
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                style={{ width: 17, height: 17, marginTop: 2, flexShrink: 0, accentColor: "var(--brand)" }}
              />
              <span>I consent to live camera capture, OCR extraction, and encrypted biometric verification.</span>
            </label>
          </div>

          <button type="submit" className="btn btn-primary" disabled={busy}>
            <Camera size={16} />
            {busy ? "Starting Session..." : "Give Consent & Open Camera"}
          </button>
        </form>
      )}

      {/* STEP 2 & 3: LIVE MONITORING STUDIO (KEEP VIDEO MOUNTED ACROSS LIVENESS -> UPLOAD) */}
      {(step === "liveness" || step === "upload") && (
        <div className="verify-studio">
          {/* Left column: live video feed OR ID upload dropzone */}
          <div className="card">
            <div style={{ display: step === "liveness" ? "block" : "none" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
                <span className="card-heading">Live Biometric Capture Viewport</span>
                <span className={`badge ${faceFound ? "badge-pass" : "badge-muted"}`}>
                  {faceFound ? "468-pt Mesh Locked" : "Aligning Face..."}
                </span>
              </div>

              <div className="camera-frame">
                <video ref={videoRef} autoPlay playsInline muted />
                <canvas ref={overlayRef} />
                <div className="camera-guide" aria-hidden="true" />
                <div className="live-tag">
                  <span className={`live-dot ${wsState === "error" ? "err" : ""}`} />
                  {wsState === "connected" ? "LIVE STREAM" : wsState === "error" ? "PAUSED" : "CONNECTING"}
                </div>
              </div>
              <p style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 10 }}>
                Look straight toward the webcam in even front lighting. Avoid heavy window backlighting or sunglasses.
              </p>
            </div>

            {step === "upload" && (
              <div>
                <h2 className="section-heading" style={{ marginBottom: 6 }}>
                  Verify Identity Document (Step 3)
                </h2>
                <p style={{ fontSize: 14, color: "var(--text-secondary)", marginBottom: 14 }}>
                  Fetch your digitally signed ID directly from DigiLocker or upload a card scan to run OCR + issuer cross-check.
                </p>

                <div className="auth-tabs" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))", marginBottom: 14 }}>
                  <button
                    type="button"
                    className={`auth-tab-btn ${docMethod === "digilocker" ? "active" : ""}`}
                    onClick={() => setDocMethod("digilocker")}
                  >
                    <ShieldCheck size={15} /> Fetch via DigiLocker
                  </button>
                  <button
                    type="button"
                    className={`auth-tab-btn ${docMethod === "upload" ? "active" : ""}`}
                    onClick={() => setDocMethod("upload")}
                  >
                    <UploadCloud size={15} /> Upload Card + Cross-Check
                  </button>
                </div>

                {docMethod === "digilocker" && (
                  <div className="card-subtle" style={{ marginBottom: 14 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                      <span style={{ fontWeight: 600, fontSize: 15, display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <ShieldCheck size={16} color="var(--brand-ink)" /> DigiLocker OAuth 2.0 Issuer Fetch
                      </span>
                      <span className={`badge ${dlResult?.sandbox ? "badge-info" : dlConnected ? "badge-pass" : "badge-muted"}`}>
                        {dlResult ? (dlResult.sandbox ? "Sandbox XMLDSig" : "Live Issuer") : dlConnected ? "Connected" : "Issuer Signed"}
                      </span>
                    </div>
                    <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 12, lineHeight: 1.5 }}>
                      Retrieve cryptographically signed Aadhaar e-KYC XML or PAN Verification Records directly from government issuers to defeat photoshopped IDs.
                    </p>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={dlConnecting || busy}
                        onClick={startDigiLockerOAuth}
                      >
                        <ExternalLink size={15} />
                        {dlConnecting ? "Authorizing DigiLocker..." : dlConnected ? "Reconnect DigiLocker" : "Connect DigiLocker"}
                      </button>
                      {dlConnected && dlDocs.map((d) => (
                        <button
                          key={d.uri}
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => fetchDigiLockerDoc(d.type, d.uri, scannedFields ? "crosscheck" : "direct")}
                        >
                          Fetch {d.type}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(docMethod === "upload" || dlResult?.needs_face_photo_upload) && (
                  <>
                    {dlResult?.needs_face_photo_upload && docMethod === "digilocker" && (
                      <div className="alert alert-info" style={{ marginBottom: 12 }}>
                        <div>
                          <strong>Photo Needed for 128-D Face Matching:</strong> This DigiLocker record had no embedded photo. Upload or snap your ID card image below to match against your live selfie.
                        </div>
                      </div>
                    )}
                    <label
                      className={`upload-dropzone ${dragOver ? "drag-over" : ""}`}
                      style={{ display: "block" }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOver(false);
                        const f = e.dataTransfer.files?.[0];
                        if (f) handleIdUpload(f);
                      }}
                    >
                      <UploadCloud size={30} color="var(--brand-ink)" style={{ margin: "0 auto 8px" }} />
                      <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text)" }}>
                        {selectedFilename
                          ? `Selected: ${selectedFilename} (drop or click to replace)`
                          : "Drag & drop ID here, or click to browse"}
                      </div>
                      <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-muted)", marginTop: 4 }}>
                        JPG, PNG, or PDF · Max 10 MB
                      </div>
                      <input
                        type="file"
                        accept=".jpg,.jpeg,.png,.pdf"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleIdUpload(f);
                        }}
                      />
                    </label>

                    <div style={{ display: "flex", justifyContent: "center", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                      <label className="btn btn-secondary btn-sm" style={{ cursor: "pointer" }}>
                        <Camera size={14} /> Snap ID with Device Camera
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          style={{ display: "none" }}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleIdUpload(f);
                          }}
                        />
                      </label>
                      {scannedFields && !dlResult && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={dlConnecting || busy}
                          onClick={startDigiLockerOAuth}
                        >
                          <ShieldCheck size={14} /> Cross-Check with DigiLocker
                        </button>
                      )}
                    </div>
                  </>
                )}

                {pdfNeedsPassword && lastUploadedFile && (
                  <div className="card-subtle" style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <input
                      type="password"
                      className="field-input"
                      style={{ flex: 1, minWidth: 180, minHeight: 36 }}
                      placeholder="Enter PDF password (e.g. AARA1998)"
                      value={pdfPassword}
                      onChange={(e) => setPdfPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy || !pdfPassword.trim()}
                      onClick={() => handleIdUpload(lastUploadedFile, pdfPassword)}
                    >
                      Unlock &amp; Scan PDF
                    </button>
                  </div>
                )}

                {previewUrl && (
                  <div style={{ marginTop: 14, textAlign: "center" }}>
                    <img
                      src={previewUrl}
                      alt="Uploaded ID preview"
                      style={{ maxHeight: 210, maxWidth: "100%", borderRadius: 10, border: "1px solid var(--border)" }}
                    />
                  </div>
                )}

                {(dlResult || scannedFields) && (
                  <div className="card-subtle" style={{ marginTop: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                      <span style={{ fontWeight: 600, fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <FileText size={16} color="var(--brand-ink)" />{" "}
                        {dlResult ? "Issuer & Extracted Identity Details" : "Extracted Document Fields"}
                      </span>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {dlResult && (
                          <span className={`badge ${dlResult.signature_valid ? "badge-pass" : "badge-fail"}`}>
                            {dlResult.signature_valid ? "XMLDSig Verified ✓" : "Signature Invalid ✕"}
                          </span>
                        )}
                        {(ocrCrossCheck || dlResult?.crosscheck) ? (
                          <span className={`badge ${(ocrCrossCheck || dlResult?.crosscheck)?.status === "MISMATCH" ? "badge-fail" : (ocrCrossCheck || dlResult?.crosscheck)?.status === "PARTIAL_MATCH" ? "badge-review" : "badge-pass"}`}>
                            {(ocrCrossCheck || dlResult?.crosscheck)?.status === "DIRECT_ISSUER_ONLY"
                              ? "Issuer Verified ✓"
                              : (ocrCrossCheck || dlResult?.crosscheck)?.status}
                          </span>
                        ) : scannedFields?.id_valid === true ? (
                          <span className="badge badge-pass">Validation Passed</span>
                        ) : scannedFields?.id_valid === false ? (
                          <span className="badge badge-fail">Validation Failed</span>
                        ) : (
                          <span className="badge badge-info">Parsed</span>
                        )}
                      </div>
                    </div>

                    {(() => {
                      const activeFields = dlResult?.fields || scannedFields;
                      return (
                        <div className="grid-2" style={{ fontSize: 14 }}>
                          <div><span style={{ color: "var(--text-muted)" }}>Type:</span> <strong>{activeFields?.id_type || "—"}</strong></div>
                          <div><span style={{ color: "var(--text-muted)" }}>ID Number:</span> <span className="mono" style={{ fontWeight: 500 }}>{activeFields?.id_number || "—"}</span></div>
                          <div><span style={{ color: "var(--text-muted)" }}>Name:</span> <strong>{activeFields?.name || "—"}</strong></div>
                          <div><span style={{ color: "var(--text-muted)" }}>DOB:</span> <strong>{activeFields?.dob || "—"}</strong></div>
                        </div>
                      );
                    })()}

                    {(ocrCrossCheck || dlResult?.crosscheck)?.field_comparison && scannedFields && dlResult && (
                      <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 6 }}>
                          OCR vs. DigiLocker Cross-Check
                        </div>
                        <div className="grid-2" style={{ gap: 6, fontSize: 12.5 }}>
                          {Object.entries((ocrCrossCheck || dlResult.crosscheck).field_comparison).map(([k, diff]) => (
                            <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "5px 8px", borderRadius: 6, background: "var(--bg-card)", border: "1px solid var(--border)" }}>
                              <span style={{ color: "var(--text-secondary)" }}>{k.toUpperCase()}</span>
                              <span className={diff.match ? "" : ""} style={{ fontWeight: 600, color: diff.match ? "var(--success)" : "var(--danger)" }}>
                                {diff.match ? "Matched ✓" : `Conflict (${diff.ocr || "—"} ≠ ${diff.issuer || "—"})`}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {(dlResult?.signature_note || scannedFields?.validation_note) && (
                      <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 8 }}>
                        Note: {dlResult?.signature_note || scannedFields?.validation_note}
                      </div>
                    )}

                    {(dlResult?.crosscheck?.warnings || []).length > 0 && (
                      <div className="alert alert-error" style={{ marginTop: 10 }}>
                        <div>
                          {(dlResult?.crosscheck?.warnings || []).map((w, i) => (
                            <div key={i}>{w}</div>
                          ))}
                        </div>
                      </div>
                    )}

                    {(!dlResult || !dlResult.needs_face_photo_upload || Boolean(scannedFields)) && (
                      <div style={{ marginTop: 14, display: "flex", gap: 10, flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={handleFaceMatch}>
                          <ScanFace size={16} />
                          {busy ? "Matching Face..." : "Look at Camera & Match Face"}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right column: live biometric telemetry & event timeline */}
          <div className="card telemetry-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="card-heading">Biometric Telemetry</span>
              <span className={`badge ${wsState === "error" ? "badge-fail" : wsState === "done" ? "badge-pass" : "badge-info"}`}>
                {wsState === "connected"
                  ? "WS Live"
                  : wsState === "done"
                  ? "Liveness Done"
                  : wsState === "error"
                  ? "Stream Error"
                  : "Connecting"}
              </span>
            </div>

            <div className="telemetry-row">
              <span>DPDP Consent</span>
              <span className="badge badge-pass">Verified</span>
            </div>

            <div className="telemetry-row">
              <span>Face Landmark Mesh</span>
              <span className={`badge ${faceFound ? "badge-pass" : "badge-muted"}`}>
                {faceFound ? "468 pts Locked" : "Searching..."}
              </span>
            </div>

            <div className="telemetry-block">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span>Blink Liveness</span>
                <span className={`badge ${liveness.liveness_passed ? "badge-pass" : "badge-review"}`}>
                  {liveness.liveness_passed
                    ? "Confirmed"
                    : `${liveness.blink_count ?? 0}/${blinkReq} Blinks`}
                </span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${blinkPct}%` }} />
              </div>
            </div>

            <div className="telemetry-block">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span>Anti-Spoof Stability</span>
                <span className={`badge ${spoof ? (spoof.is_live ? "badge-pass" : "badge-fail") : "badge-muted"}`}>
                  {spoof ? (spoof.is_live ? `Live (${spoof.spoof_score})` : `Warning (${spoof.spoof_score})`) : "Sampling..."}
                </span>
              </div>
              <div className="progress-track">
                <div
                  className={`progress-fill ${spoof && !spoof.is_live ? "warn" : ""}`}
                  style={{ width: `${spoofPct}%` }}
                />
              </div>
              {spoof && (spoof.texture_score !== undefined || spoof.bezel_score !== undefined) && (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12, fontWeight: 500, color: "var(--text-secondary)", marginTop: 6 }}>
                  {spoof.bezel_score !== undefined && <span>Bezel: {spoof.bezel_score}</span>}
                  {spoof.texture_score !== undefined && <span>Texture: {spoof.texture_score}</span>}
                  {spoof.frequency_score !== undefined && <span>FFT: {spoof.frequency_score}</span>}
                </div>
              )}
            </div>

            <div className="telemetry-row">
              <span>Document &amp; DigiLocker</span>
              <span className={`badge ${(dlResult?.crosscheck?.status === "MISMATCH" || dlResult?.signature_valid === false) ? "badge-fail" : (dlResult?.digilocker_verified || scannedFields) ? "badge-pass" : "badge-muted"}`}>
                {dlResult
                  ? dlResult.signature_valid && dlResult.crosscheck.status !== "MISMATCH"
                    ? `${dlResult.doc_code} Verified`
                    : "Conflict Flagged"
                  : scannedFields
                  ? scannedFields.id_type || "Scanned"
                  : "Pending"}
              </span>
            </div>

            {events.length > 0 && (
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)", marginBottom: 6 }}>
                  Real-Time Event Timeline
                </div>
                <div className="event-timeline">
                  {events.map((ev) => (
                    <div className="event-timeline-item" key={ev.id}>
                      <span style={{ color: ev.tone === "warn" ? "var(--danger)" : ev.tone === "ok" ? "var(--success)" : "var(--text-secondary)" }}>
                        {ev.label}
                      </span>
                      <span className="mono" style={{ color: "var(--text-muted)", flexShrink: 0 }}>{ev.time}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
              {step === "liveness" && (wsState === "error" || wsState === "idle") && (
                <button type="button" className="btn btn-primary btn-sm" style={{ flex: 1 }} disabled={busy} onClick={retryCamera}>
                  <RefreshCw size={13} /> Retry Camera
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" style={{ flex: 1 }} onClick={resetWizard}>
                <RotateCcw size={13} /> Cancel &amp; Restart
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 4: VERDICT RECEIPT & PRINTABLE CERTIFICATE */}
      {step === "result" && matchResult && (
        <div className="card page-narrow" style={{ margin: "0 auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12, borderBottom: "1px solid var(--border)", paddingBottom: 16, marginBottom: 18 }}>
            <div>
              <div style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-muted)", fontWeight: 500 }}>
                PehchaanAI Verification Certificate
              </div>
              <h2 className="section-heading" style={{ marginTop: 4 }}>
                {matchResult.verdict.message}
              </h2>
              <div style={{ fontSize: 14, color: "var(--text-secondary)", marginTop: 4 }}>
                Applicant: <strong style={{ color: "var(--text)" }}>{fullName}</strong> · Purpose: {purpose}
              </div>
            </div>

            <div style={{ textAlign: "right" }}>
              <span
                className={`badge ${
                  matchResult.verdict.verdict === "PASS"
                    ? "badge-pass"
                    : matchResult.verdict.verdict === "REVIEW"
                    ? "badge-review"
                    : "badge-fail"
                }`}
                style={{ fontSize: 13, padding: "6px 14px" }}
              >
                {matchResult.verdict.verdict}
              </span>
              <div className="mono" style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 6 }}>
                Ref: {trackingCode}
              </div>
            </div>
          </div>

          <div className="grid-3" style={{ marginBottom: 18 }}>
            <div className="card-subtle">
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)" }}>Face Match Confidence</div>
              <div className="tabular" style={{ fontSize: 28, fontWeight: 600, color: "var(--brand)", marginTop: 2 }}>
                {matchResult.match.confidence !== null ? `${matchResult.match.confidence.toFixed(1)}%` : "—"}
              </div>
            </div>

            <div className="card-subtle">
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)" }}>Unified Fraud Risk</div>
              <div className="tabular" style={{ fontSize: 28, fontWeight: 600, marginTop: 2 }}>
                {matchResult.fraud.fraud_score.toFixed(1)}/100{" "}
                <span className="badge badge-muted">{matchResult.fraud.risk_level}</span>
              </div>
            </div>

            <div className="card-subtle">
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)" }}>Document &amp; Issuer</div>
              <div style={{ fontSize: 16, fontWeight: 600, marginTop: 6 }}>
                {dlResult?.fields?.id_type || scannedFields?.id_type || "ID Card"}
              </div>
              {dlResult && (
                <div style={{ marginTop: 4 }}>
                  <span className={`badge ${dlResult.digilocker_verified ? "badge-pass" : "badge-fail"}`}>
                    {dlResult.digilocker_verified ? "DigiLocker Verified ✓" : "Cross-Check Mismatch"}
                  </span>
                </div>
              )}
            </div>
          </div>

          {aiExplain && (
            <div className="alert alert-info" style={{ flexDirection: "column", gap: 6, marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, width: "100%", flexWrap: "wrap" }}>
                <Sparkles size={15} /> {aiExplain.headline}
                <span className="badge badge-muted" style={{ marginLeft: "auto" }}>{aiExplain.provider}</span>
              </div>
              <p>{aiExplain.summary}</p>
              {aiExplain.next_steps.length > 0 && (
                <ul style={{ paddingLeft: 18, marginTop: 4 }}>
                  {aiExplain.next_steps.map((ns, i) => (
                    <li key={i}>{ns}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="card-subtle" style={{ marginBottom: 18 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>Explainable Audit Signals</div>
            <ul style={{ paddingLeft: 18, fontSize: 14, color: "var(--text-secondary)", display: "flex", flexDirection: "column", gap: 4 }}>
              {(matchResult.verdict.verdict_reasons || []).map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>

          <div className="no-print" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-primary" onClick={() => window.print()}>
              <Printer size={15} /> Print / Save Certificate
            </button>
            <Link to={`/status?ref=${encodeURIComponent(trackingCode)}`} className="btn btn-secondary">
              <Search size={15} /> View Status &amp; Privacy Erasure
            </Link>
            <button type="button" className="btn btn-secondary" onClick={resetWizard}>
              <RotateCcw size={15} /> New Verification
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
