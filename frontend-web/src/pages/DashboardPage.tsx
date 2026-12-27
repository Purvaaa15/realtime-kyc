// src/pages/DashboardPage.tsx
// Compliance Reviewer Operations Portal: KPIs, SVG Analytics, Encrypted Vault,
// Sortable & Paginated Session Queue with Live WebSocket Push Alerts, AI Triage Brief,
// Encrypted Evidence Viewer, Approve/Escalate/Reject actions, and CSV/JSON Exports.
import React, { useEffect, useMemo, useState } from "react";
import {
  ShieldCheck,
  Download,
  RefreshCw,
  Trash2,
  Eye,
  Sparkles,
  X,
  Lock,
  Radio,
  Printer,
  Bell,
  Search,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Users,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Gauge,
} from "lucide-react";
import { apiRequest, buildAuthHeaders } from "../api/client";
import { useAuth } from "../context/AuthContext";
import type {
  AuditEventItem,
  DashboardAnalytics,
  DashboardStats,
  ReviewerAiSummary,
  SessionRecord,
  UserProfile,
  VaultStats,
} from "../types/kyc";

function playNotificationChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(587.33, now);
    gain1.gain.setValueAtTime(0.28, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.35);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(880.0, now + 0.12);
    gain2.gain.setValueAtTime(0.32, now + 0.12);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.65);
  } catch (e) {
    console.warn("Chime error:", e);
  }
}

function triggerDesktopNotification(title: string, body: string, onClick?: () => void) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const notif = new Notification(title, {
      body,
      requireInteraction: true,
    });
    if (onClick) {
      notif.onclick = () => {
        window.focus();
        onClick();
        notif.close();
      };
    }
  } catch (e) {
    console.warn("Desktop notification error:", e);
  }
}

type SortKey = "date" | "confidence" | "fraud";

export const DashboardPage: React.FC = () => {
  const { isReviewer, user, loginWithToken, unlockWithPasscode } = useAuth();

  // Login state when not yet authenticated as reviewer
  const [passcode, setPasscode] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);

  // Dashboard operational data
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [vaultStats, setVaultStats] = useState<VaultStats | null>(null);
  const [retentionDays, setRetentionDays] = useState<number>(30);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [verdictFilter, setVerdictFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const pageSize = 12;

  const [loadingData, setLoadingData] = useState<boolean>(false);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);
  const [bannerMsg, setBannerMsg] = useState<string>("");
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [urgentAlert, setUrgentAlert] = useState<{
    id: string;
    name: string;
    ref: string;
    conf?: number;
    risk?: number;
  } | null>(null);

  // Vault purge confirmation modal state
  const [purgeModalOpen, setPurgeModalOpen] = useState<boolean>(false);
  const [purgeBusy, setPurgeBusy] = useState<boolean>(false);

  // Detail modal state
  const [detailSession, setDetailSession] = useState<SessionRecord | null>(null);
  const [detailTrail, setDetailTrail] = useState<AuditEventItem[]>([]);
  const [detailVault, setDetailVault] = useState<{ has_id: boolean; has_selfie: boolean }>({
    has_id: false,
    has_selfie: false,
  });
  const [aiBrief, setAiBrief] = useState<ReviewerAiSummary | null>(null);
  const [idImgUrl, setIdImgUrl] = useState<string | null>(null);
  const [selfieImgUrl, setSelfieImgUrl] = useState<string | null>(null);
  const [evidenceLoaded, setEvidenceLoaded] = useState<boolean>(false);
  const [maskAadhaar, setMaskAadhaar] = useState<boolean>(true);
  const [aadhaarRedacted, setAadhaarRedacted] = useState<boolean | null>(null);
  const [decrypting, setDecrypting] = useState<boolean>(false);
  const [reviewNote, setReviewNote] = useState<string>("");
  const [reviewBusy, setReviewBusy] = useState<boolean>(false);

  const revokeImages = () => {
    if (idImgUrl) URL.revokeObjectURL(idImgUrl);
    if (selfieImgUrl) URL.revokeObjectURL(selfieImgUrl);
    setIdImgUrl(null);
    setSelfieImgUrl(null);
  };

  useEffect(() => {
    return () => revokeImages();
  }, []);

  const loadAll = async (filter = verdictFilter, days = retentionDays, silent = false) => {
    if (!isReviewer) return;
    if (!silent) setLoadingData(true);
    try {
      const [s, a, sessRes, v] = await Promise.all([
        apiRequest<DashboardStats>("/api/dashboard/stats"),
        apiRequest<DashboardAnalytics>("/api/dashboard/analytics"),
        apiRequest<{ sessions: SessionRecord[] }>(`/api/dashboard/sessions?verdict=${encodeURIComponent(filter)}`),
        apiRequest<VaultStats>(`/api/dashboard/vault/stats?retention_days=${days}`),
      ]);
      setStats(s);
      setAnalytics(a);
      setSessions(sessRes.sessions);
      setVaultStats(v);
    } catch (err) {
      setBannerMsg(`Failed to load dashboard data: ${(err as Error).message}`);
    } finally {
      if (!silent) setLoadingData(false);
    }
  };

  useEffect(() => {
    if (isReviewer) loadAll(verdictFilter, retentionDays);
  }, [isReviewer, verdictFilter]);

  useEffect(() => {
    setPage(1);
  }, [verdictFilter, searchQuery, sortKey, sortAsc]);

  // Optional 10-second live polling
  useEffect(() => {
    if (!isReviewer || !autoRefresh) return;
    const id = window.setInterval(() => {
      loadAll(verdictFilter, retentionDays, true);
    }, 10000);
    return () => window.clearInterval(id);
  }, [isReviewer, autoRefresh, verdictFilter, retentionDays]);

  // Real-Time Reviewer Push Notifications (/ws/reviewer)
  useEffect(() => {
    if (!isReviewer) return;

    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProto}//${window.location.host}/ws/reviewer`;
    let ws: WebSocket | null = null;
    let timer: number | null = null;

    const connect = () => {
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
          setWsConnected(true);
        };
        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "NEW_REVIEW_REQUIRED" && msg.session) {
              playNotificationChime();
              const s = msg.session;
              const name = s.applicant_name || "Applicant";
              const ref = s.tracking_code || (s.id ? s.id.slice(0, 8) : "Pending");
              const conf = s.match_confidence ? `${Number(s.match_confidence).toFixed(1)}%` : "N/A";
              const risk = s.fraud_score != null ? `${Number(s.fraud_score).toFixed(1)}/100` : "N/A";

              setUrgentAlert({
                id: s.id,
                name,
                ref,
                conf: s.match_confidence,
                risk: s.fraud_score,
              });

              triggerDesktopNotification(
                `KYC Review Required: ${name}`,
                `Tracking: ${ref} | Match: ${conf} | Risk: ${risk}\nClick to inspect documents and approve/reject.`,
                () => {
                  if (s.id) openDetailModal(s.id);
                }
              );

              loadAll(verdictFilter, retentionDays, true);
            } else if (msg.type === "SESSION_COMPLETED") {
              const name = msg.applicant_name || "Applicant";
              const v = msg.verdict || "COMPLETED";
              setBannerMsg(`New Verification Recorded: ${name} — Result: ${v}`);
              loadAll(verdictFilter, retentionDays, true);
            } else if (msg.type === "SESSION_REVIEWED") {
              loadAll(verdictFilter, retentionDays, true);
            }
          } catch {
            // Heartbeat
          }
        };
        ws.onclose = () => {
          setWsConnected(false);
          timer = window.setTimeout(connect, 3500);
        };
        ws.onerror = () => {
          if (ws) ws.close();
        };
      } catch (e) {
        console.warn("WebSocket connect error:", e);
      }
    };

    connect();

    return () => {
      if (timer) window.clearTimeout(timer);
      if (ws) ws.close();
    };
  }, [isReviewer, verdictFilter, retentionDays]);

  const handleTestAlert = () => {
    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
    playNotificationChime();
    setUrgentAlert({
      id: "test-" + Date.now().toString(16),
      name: "Sample Applicant (Preview Alert)",
      ref: "KYC-TEST77",
      conf: 52.4,
      risk: 28.5,
    });
    triggerDesktopNotification(
      "KYC Review Required: Sample Applicant",
      "Tracking: KYC-TEST77 | Match: 52.4% | Risk: 28.5/100\nClick to inspect documents and approve/reject."
    );
  };

  const closeDetailModal = () => {
    revokeImages();
    setDetailSession(null);
    setAiBrief(null);
  };

  useEffect(() => {
    if (!detailSession && !purgeModalOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (purgeModalOpen && !purgeBusy) {
        setPurgeModalOpen(false);
      } else if (detailSession) {
        closeDetailModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [detailSession, purgeModalOpen, purgeBusy]);

  const handleReviewerLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setLoginBusy(true);
    try {
      if (email.trim()) {
        const res = await apiRequest<{ success: boolean; token?: string; user?: UserProfile }>("/api/dashboard/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.trim(), password }),
        });
        if (res.token && res.user) loginWithToken(res.token, res.user);
      } else {
        await apiRequest<{ success: boolean }>("/api/dashboard/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: passcode }),
        });
        unlockWithPasscode(passcode);
      }
    } catch (err) {
      setLoginError((err as Error).message);
    } finally {
      setLoginBusy(false);
    }
  };

  const confirmPurgeVault = async () => {
    setPurgeBusy(true);
    try {
      const res = await apiRequest<{ deleted_count: number; retention_days: number; stats: VaultStats }>(
        "/api/dashboard/vault/purge",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ retention_days: retentionDays }),
        }
      );
      setVaultStats(res.stats);
      setPurgeModalOpen(false);
      setBannerMsg(`Purged ${res.deleted_count} expired evidence blob(s) (>${res.retention_days}d).`);
    } catch (err) {
      setPurgeModalOpen(false);
      setBannerMsg(`Vault purge failed: ${(err as Error).message}`);
    } finally {
      setPurgeBusy(false);
    }
  };

  const handleExport = async (fmt: "csv" | "json") => {
    try {
      const resp = await fetch(
        `/api/dashboard/compliance/export?format=${fmt}&verdict=${encodeURIComponent(verdictFilter)}`,
        { headers: buildAuthHeaders() }
      );
      if (!resp.ok) throw new Error(`Export failed (${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pehchaanai_compliance_report.${fmt}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setBannerMsg((err as Error).message);
    }
  };

  const openDetailModal = async (sessionId: string) => {
    revokeImages();
    setEvidenceLoaded(false);
    setMaskAadhaar(true);
    setAadhaarRedacted(null);
    setAiBrief(null);
    setReviewNote("");

    try {
      const detail = await apiRequest<{
        session: SessionRecord;
        audit_trail: AuditEventItem[];
        vault: { has_id: boolean; has_selfie: boolean };
      }>(`/api/dashboard/sessions/${encodeURIComponent(sessionId)}`);
      setDetailSession(detail.session);
      setDetailTrail(detail.audit_trail);
      setDetailVault(detail.vault);

      apiRequest<ReviewerAiSummary>(`/api/dashboard/sessions/${encodeURIComponent(sessionId)}/ai-summary`)
        .then(setAiBrief)
        .catch(() => {});
    } catch (err) {
      setBannerMsg((err as Error).message);
    }
  };

  const decryptEvidence = async (useMask = maskAadhaar) => {
    if (!detailSession) return;
    setDecrypting(true);
    revokeImages();
    try {
      let idWasRedacted: boolean | null = null;
      const fetchOne = async (kind: "id" | "selfie", avail: boolean) => {
        if (!avail) return null;
        const resp = await fetch(
          `/api/dashboard/sessions/${encodeURIComponent(detailSession.id)}/evidence/${kind}?masked=${useMask ? "true" : "false"}`,
          { headers: buildAuthHeaders() }
        );
        if (!resp.ok) return null;
        if (kind === "id") {
          idWasRedacted = resp.headers.get("X-Aadhaar-Redacted") === "true";
        }
        return URL.createObjectURL(await resp.blob());
      };

      const [idUrl, selfieUrl] = await Promise.all([
        fetchOne("id", detailVault.has_id),
        fetchOne("selfie", detailVault.has_selfie),
      ]);
      setIdImgUrl(idUrl);
      setSelfieImgUrl(selfieUrl);
      setAadhaarRedacted(idWasRedacted);
      setEvidenceLoaded(true);

      const refreshed = await apiRequest<{ audit_trail: AuditEventItem[] }>(
        `/api/dashboard/sessions/${encodeURIComponent(detailSession.id)}`
      );
      setDetailTrail(refreshed.audit_trail);
    } finally {
      setDecrypting(false);
    }
  };

  const submitReview = async (action: "approved" | "escalated" | "rejected") => {
    if (!detailSession) return;
    setReviewBusy(true);
    try {
      await apiRequest(`/api/dashboard/sessions/${encodeURIComponent(detailSession.id)}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          reviewer: user?.full_name || "Compliance Reviewer",
          note: reviewNote.trim(),
        }),
      });
      closeDetailModal();
      setBannerMsg(`Session ${detailSession.tracking_code} marked ${action.toUpperCase()}.`);
      await loadAll(verdictFilter, retentionDays);
    } catch (err) {
      setBannerMsg((err as Error).message);
    } finally {
      setReviewBusy(false);
    }
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(false);
    }
  };

  const sortedSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = sessions.filter((s) => {
      if (!q) return true;
      return (
        s.id.toLowerCase().includes(q) ||
        (s.tracking_code || "").toLowerCase().includes(q) ||
        (s.applicant_name || "").toLowerCase().includes(q) ||
        ((s.id_fields?.id_type || "").toLowerCase().includes(q))
      );
    });

    const copy = [...filtered];
    copy.sort((a, b) => {
      let diff = 0;
      if (sortKey === "date") {
        diff = (a.created_at ? new Date(a.created_at).getTime() : 0) - (b.created_at ? new Date(b.created_at).getTime() : 0);
      } else if (sortKey === "confidence") {
        diff = (a.match_confidence || 0) - (b.match_confidence || 0);
      } else if (sortKey === "fraud") {
        diff = (a.fraud_score || 0) - (b.fraud_score || 0);
      }
      return sortAsc ? diff : -diff;
    });
    return copy;
  }, [sessions, searchQuery, sortKey, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(sortedSessions.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedSessions = sortedSessions.slice((safePage - 1) * pageSize, safePage * pageSize);

  if (!isReviewer) {
    return (
      <div className="page-container" style={{ maxWidth: 480 }}>
        <form className="card" onSubmit={handleReviewerLogin}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
            <div className="feature-icon" style={{ marginBottom: 0 }}>
              <ShieldCheck size={20} />
            </div>
            <div>
              <h1 className="section-heading">Compliance Reviewer Portal</h1>
              <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>Protected Financial Operations Console</p>
            </div>
          </div>
          <p style={{ fontSize: 14, color: "var(--text-secondary)", margin: "12px 0 16px" }}>
            Enter your dashboard passcode or sign in with your reviewer account (<span className="mono">reviewer@pehchaanai.local</span>).
          </p>

          {loginError && <div className="alert alert-error" style={{ marginBottom: 14 }}>{loginError}</div>}

          <div className="field-group">
            <label className="field-label">Reviewer Passcode</label>
            <input
              type="password"
              className="field-input"
              placeholder="Enter passcode (e.g. admin123)"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
            />
          </div>

          <div style={{ textAlign: "center", fontSize: 12, color: "var(--text-muted)", margin: "12px 0", fontWeight: 500 }}>
            OR REVIEWER ACCOUNT
          </div>

          <div className="field-group">
            <label className="field-label">Email</label>
            <input type="email" className="field-input" placeholder="reviewer@pehchaanai.local" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field-group">
            <label className="field-label">Password</label>
            <input type="password" className="field-input" placeholder="Enter password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: "100%" }} disabled={loginBusy}>
            {loginBusy ? "Verifying..." : "Unlock Reviewer Portal"}
          </button>
        </form>
      </div>
    );
  }

  const totalVerdicts = analytics
    ? Math.max(1, analytics.verdicts.PASS + analytics.verdicts.REVIEW + analytics.verdicts.FAIL + analytics.verdicts.INCOMPLETE)
    : 1;

  const filterCounts: Record<string, number | undefined> = {
    ALL: stats?.total,
    PASS: analytics?.verdicts.PASS,
    REVIEW: analytics?.verdicts.REVIEW,
    FAIL: analytics?.verdicts.FAIL,
    INCOMPLETE: analytics?.verdicts.INCOMPLETE,
  };

  const fraudEvent = detailTrail.find((e) => e.event_type === "fraud_risk_assessed");
  const breakdown = (fraudEvent?.details?.breakdown || {}) as Record<string, number>;

  // Donut segments for SVG Verdict Distribution chart
  const donutSegments = analytics
    ? (() => {
        const items = [
          { key: "PASS", count: analytics.verdicts.PASS, color: "#16A34A" },
          { key: "REVIEW", count: analytics.verdicts.REVIEW, color: "#D97706" },
          { key: "FAIL", count: analytics.verdicts.FAIL, color: "#DC2626" },
          { key: "INCOMPLETE", count: analytics.verdicts.INCOMPLETE, color: "#64748B" },
        ];
        const r = 34;
        const c = 2 * Math.PI * r;
        let offset = 0;
        return items.map((it) => {
          const frac = it.count / totalVerdicts;
          const dash = frac * c;
          const seg = { ...it, dash, gap: c - dash, offset };
          offset += dash;
          return seg;
        });
      })()
    : [];

  const maxDocCount = analytics
    ? Math.max(1, ...Object.values(analytics.id_types || {}))
    : 1;

  return (
    <div className="page-container">
      <div className={detailSession ? "no-print" : ""}>
        {/* Operations Header */}
        <div className="page-header">
          <div>
            <h1 className="page-title">Compliance &amp; Fraud Operations Portal</h1>
            <p className="page-subtitle">
              Real-time analytics, AI case triage, Encrypted Evidence Vault inspection, and audit exports.
            </p>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span className={`badge ${wsConnected ? "badge-pass" : "badge-review"}`} style={{ padding: "6px 10px" }}>
              <span className={wsConnected ? "dot-ok" : "dot-warn"} />
              {wsConnected ? "Live Alerts Connected" : "Connecting Alerts..."}
            </span>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleTestAlert}
              title="Play sound chime and test browser desktop notification"
            >
              <Bell size={14} /> Test Alert
            </button>

            <button
              type="button"
              className={`btn btn-sm ${autoRefresh ? "btn-primary" : "btn-secondary"}`}
              onClick={() => setAutoRefresh((v) => !v)}
              title="Poll dashboard every 10 seconds"
            >
              <Radio size={14} /> {autoRefresh ? "Live Auto (10s)" : "Auto-Refresh"}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExport("csv")}>
              <Download size={14} /> Export CSV
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExport("json")}>
              <Download size={14} /> Export JSON
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => loadAll(verdictFilter, retentionDays)}>
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        </div>

        {/* Urgent Reviewer Push Notification Banner */}
        {urgentAlert && (
          <div
            className="alert alert-error"
            style={{
              marginBottom: 16,
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              padding: "14px 18px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 8,
                  background: "var(--bg-card)",
                  border: "1px solid var(--danger-border)",
                  display: "grid",
                  placeItems: "center",
                  color: "var(--danger)",
                  flexShrink: 0,
                }}
              >
                <Bell size={18} />
              </div>
              <div>
                <div style={{ fontWeight: 600, color: "var(--danger)", fontSize: 15 }}>
                  Action Required: KYC Verification Flagged for Review
                </div>
                <div style={{ fontSize: 14, color: "var(--text)", marginTop: 2 }}>
                  Applicant: <strong>{urgentAlert.name}</strong> (<span className="mono">{urgentAlert.ref}</span>)
                  {urgentAlert.conf != null && <span> · Match Conf: <strong>{Number(urgentAlert.conf).toFixed(1)}%</strong></span>}
                  {urgentAlert.risk != null && <span> · Fraud Score: <strong>{Number(urgentAlert.risk).toFixed(1)}/100</strong></span>}
                </div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {urgentAlert.id && !urgentAlert.id.startsWith("test-") && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    openDetailModal(urgentAlert.id);
                    setUrgentAlert(null);
                  }}
                >
                  Inspect &amp; Review
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setUrgentAlert(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}

        {bannerMsg && (
          <div className="alert alert-info" style={{ marginBottom: 14, justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
            <span>{bannerMsg}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBannerMsg("")}>Dismiss</button>
          </div>
        )}

        {/* KPI Cards */}
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-lbl">Total Sessions</span>
              <Users size={15} color="var(--text-secondary)" />
            </div>
            <div className="kpi-val">{stats?.total ?? "—"}</div>
            <div className="kpi-foot">All recorded KYC flows</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-lbl">Passed</span>
              <CheckCircle2 size={15} color="var(--success)" />
            </div>
            <div className="kpi-val" style={{ color: "var(--success)" }}>{stats?.passed ?? "—"}</div>
            <div className="kpi-foot">Automated clear identity</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-lbl">Needs Review</span>
              <AlertTriangle size={15} color="var(--warning)" />
            </div>
            <div className="kpi-val" style={{ color: "var(--warning)" }}>{stats?.review ?? "—"}</div>
            <div className="kpi-foot">Human triage queue</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-lbl">Failed</span>
              <XCircle size={15} color="var(--danger)" />
            </div>
            <div className="kpi-val" style={{ color: "var(--danger)" }}>{stats?.failed ?? "—"}</div>
            <div className="kpi-foot">Rejected / spoof flagged</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-lbl">Pass Rate</span>
              <Gauge size={15} color="var(--brand-ink)" />
            </div>
            <div className="kpi-val" style={{ color: "var(--brand)" }}>{stats ? `${stats.pass_rate}%` : "—"}</div>
            <div className="kpi-foot">Completed approval ratio</div>
          </div>
        </div>

        {/* Analytics & Risk Charts Row */}
        {analytics && (
          <div className="analytics-grid">
            {/* Card 1: SVG Donut + Verdict Distribution */}
            <div className="card">
              <div className="card-heading" style={{ marginBottom: 10 }}>Verdict Distribution</div>
              <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                <svg width="88" height="88" viewBox="0 0 88 88" style={{ flexShrink: 0 }} aria-label="Verdict distribution donut chart">
                  <circle cx="44" cy="44" r="34" fill="none" stroke="var(--bg-muted)" strokeWidth="11" />
                  {donutSegments.map((seg) =>
                    seg.count > 0 ? (
                      <circle
                        key={seg.key}
                        cx="44"
                        cy="44"
                        r="34"
                        fill="none"
                        stroke={seg.color}
                        strokeWidth="11"
                        strokeDasharray={`${seg.dash} ${seg.gap}`}
                        strokeDashoffset={-seg.offset}
                        transform="rotate(-90 44 44)"
                      />
                    ) : null
                  )}
                  <text x="44" y="47" textAnchor="middle" fontSize="13" fontWeight="600" fill="var(--text)" className="tabular">
                    {analytics.total}
                  </text>
                </svg>

                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 5, fontSize: 13 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "var(--success)", fontWeight: 500 }}>Pass</span>
                    <strong className="tabular">{analytics.verdicts.PASS}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "var(--warning)", fontWeight: 500 }}>Review</span>
                    <strong className="tabular">{analytics.verdicts.REVIEW}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "var(--danger)", fontWeight: 500 }}>Fail</span>
                    <strong className="tabular">{analytics.verdicts.FAIL}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "var(--text-muted)", fontWeight: 500 }}>Incomplete</span>
                    <strong className="tabular">{analytics.verdicts.INCOMPLETE}</strong>
                  </div>
                </div>
              </div>
              <div className="dist-bar">
                <div style={{ width: `${(analytics.verdicts.PASS / totalVerdicts) * 100}%`, background: "var(--success)" }} />
                <div style={{ width: `${(analytics.verdicts.REVIEW / totalVerdicts) * 100}%`, background: "var(--warning)" }} />
                <div style={{ width: `${(analytics.verdicts.FAIL / totalVerdicts) * 100}%`, background: "var(--danger)" }} />
                <div style={{ width: `${(analytics.verdicts.INCOMPLETE / totalVerdicts) * 100}%`, background: "#64748B" }} />
              </div>
            </div>

            {/* Card 2: Operational & Fraud Performance */}
            <div className="card">
              <div className="card-heading" style={{ marginBottom: 12 }}>Operational &amp; Risk Telemetry</div>
              <div className="grid-2" style={{ gap: 10 }}>
                <div className="card-subtle" style={{ padding: "10px 12px" }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)" }}>Avg Match Conf</div>
                  <div className="tabular" style={{ fontSize: 18, fontWeight: 600, color: "var(--brand)" }}>{analytics.avg_confidence}%</div>
                </div>
                <div className="card-subtle" style={{ padding: "10px 12px" }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)" }}>Avg Fraud Risk</div>
                  <div className="tabular" style={{ fontSize: 18, fontWeight: 600 }}>{analytics.avg_fraud_score}</div>
                </div>
                <div className="card-subtle" style={{ padding: "10px 12px" }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)" }}>Avg Turnaround</div>
                  <div className="tabular" style={{ fontSize: 18, fontWeight: 600 }}>{analytics.avg_duration_sec}s</div>
                </div>
                <div className="card-subtle" style={{ padding: "10px 12px" }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)" }}>Spoof / High Risk</div>
                  <div className="tabular" style={{ fontSize: 16, fontWeight: 600, color: analytics.spoof_flagged > 0 ? "var(--danger)" : "var(--text)" }}>
                    {analytics.spoof_flagged} ({analytics.spoof_rate}%) · {analytics.high_risk_count}
                  </div>
                </div>
              </div>
            </div>

            {/* Card 3: Document Type Distribution Bars */}
            <div className="card">
              <div className="card-heading" style={{ marginBottom: 12 }}>Document Breakdown</div>
              {Object.keys(analytics.id_types).length === 0 ? (
                <div style={{ fontSize: 14, color: "var(--text-muted)" }}>No scanned documents recorded yet.</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {Object.entries(analytics.id_types).map(([doc, count]) => (
                    <div key={doc}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 3 }}>
                        <span style={{ fontWeight: 500 }}>{doc}</span>
                        <span className="tabular" style={{ color: "var(--text-secondary)" }}>{count}</span>
                      </div>
                      <div className="progress-track" style={{ marginTop: 0 }}>
                        <div
                          className="progress-fill"
                          style={{ width: `${Math.max(8, Math.round((count / maxDocCount) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Vault Retention Bar */}
        <div className="card" style={{ marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="badge badge-pass"><Lock size={12} /> Encrypted Vault (AES-128 Fernet)</span>
            <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              {vaultStats
                ? `${vaultStats.total_files} blobs (${vaultStats.id_files} ID, ${vaultStats.selfie_files} selfie · ${vaultStats.total_kb} KB) · ${vaultStats.expired_count} expired (>${vaultStats.retention_days}d)`
                : "Loading vault telemetry..."}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <label style={{ fontSize: 13, fontWeight: 500, color: "var(--text-secondary)" }} htmlFor="retDaysInput">
              Retention (d):
            </label>
            <input
              id="retDaysInput"
              type="number"
              min={0}
              className="field-input"
              style={{ width: 74, minHeight: 34, padding: "5px 8px", fontSize: 13 }}
              value={retentionDays}
              onChange={(e) => {
                const d = Math.max(0, parseInt(e.target.value || "30", 10) || 0);
                setRetentionDays(d);
                apiRequest<VaultStats>(`/api/dashboard/vault/stats?retention_days=${d}`)
                  .then(setVaultStats)
                  .catch(() => {});
              }}
            />
            <button type="button" className="btn btn-danger btn-sm" onClick={() => setPurgeModalOpen(true)}>
              <Trash2 size={13} /> Purge Expired
            </button>
          </div>
        </div>

        {/* Filters & Search */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {["ALL", "PASS", "REVIEW", "FAIL", "INCOMPLETE"].map((f) => (
              <button
                key={f}
                type="button"
                className={`btn btn-sm ${verdictFilter === f ? "btn-primary" : "btn-secondary"}`}
                onClick={() => setVerdictFilter(f)}
              >
                {f}{filterCounts[f] !== undefined ? ` (${filterCounts[f]})` : ""}
              </button>
            ))}
          </div>

          <div className="search-wrap">
            <Search size={14} className="search-wrap-icon" />
            <input
              className="field-input search-input"
              placeholder="Search tracking code, applicant, ID type..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {/* Sessions Table */}
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Ref / Session</th>
                <th>Applicant</th>
                <th className="sortable" onClick={() => toggleSort("date")}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    Date <ArrowUpDown size={12} />
                  </span>
                </th>
                <th>Verdict</th>
                <th className="sortable" onClick={() => toggleSort("confidence")}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    Confidence <ArrowUpDown size={12} />
                  </span>
                </th>
                <th className="sortable" onClick={() => toggleSort("fraud")}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    Fraud Risk <ArrowUpDown size={12} />
                  </span>
                </th>
                <th>ID Type</th>
                <th>Review</th>
              </tr>
            </thead>
            <tbody>
              {loadingData && sessions.length === 0 ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={8}>
                      <div className="skeleton-line" style={{ width: `${92 - i * 6}%` }} />
                    </td>
                  </tr>
                ))
              ) : pagedSessions.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: "center", color: "var(--text-muted)", padding: 28 }}>
                    No matching verification sessions found.
                  </td>
                </tr>
              ) : (
                pagedSessions.map((s) => (
                  <tr key={s.id} onClick={() => openDetailModal(s.id)}>
                    <td className="mono" style={{ fontWeight: 500 }}>{s.tracking_code || s.id.slice(0, 8)}</td>
                    <td>{s.applicant_name || <span style={{ color: "var(--text-muted)" }}>Anonymous</span>}</td>
                    <td className="tabular">{s.created_at ? new Date(s.created_at).toLocaleString() : "—"}</td>
                    <td>
                      <span className={`badge ${s.verdict === "PASS" ? "badge-pass" : s.verdict === "REVIEW" ? "badge-review" : s.verdict === "FAIL" ? "badge-fail" : "badge-muted"}`}>
                        {s.verdict || "INCOMPLETE"}
                      </span>
                    </td>
                    <td className="tabular">{s.match_confidence ? `${s.match_confidence.toFixed(1)}%` : "—"}</td>
                    <td>
                      <span className={`badge tabular ${s.fraud_score >= 55 ? "badge-fail" : s.fraud_score >= 25 ? "badge-review" : "badge-pass"}`}>
                        {(s.fraud_score || 0).toFixed(1)}
                      </span>
                    </td>
                    <td>
                      {s.id_fields?.id_type || "—"}
                      {s.digilocker_verified && (
                        <span className="badge badge-pass" style={{ marginLeft: 6 }}>DigiLocker</span>
                      )}
                      {s.crosscheck_result?.status === "MISMATCH" && (
                        <span className="badge badge-fail" style={{ marginLeft: 6 }}>Mismatch</span>
                      )}
                    </td>
                    <td>{s.review_action ? <span className="badge badge-info">{s.review_action}</span> : "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {sortedSessions.length > 0 && (
            <div className="table-footer">
              <span>
                Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, sortedSessions.length)} of{" "}
                {sortedSessions.length} session(s)
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={14} /> Prev
                </button>
                <span className="tabular" style={{ fontSize: 12.5, padding: "0 6px" }}>
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Vault Purge Confirmation Modal */}
        {purgeModalOpen && (
          <div
            className="modal-backdrop"
            onClick={() => {
              if (!purgeBusy) setPurgeModalOpen(false);
            }}
          >
            <div className="modal-panel modal-panel-sm" role="dialog" aria-modal="true" aria-label="Confirm vault purge" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 16, color: "var(--danger)" }}>
                  Purge Expired Evidence Blobs
                </div>
                <button type="button" className="btn btn-secondary btn-sm" disabled={purgeBusy} onClick={() => setPurgeModalOpen(false)}>
                  <X size={14} />
                </button>
              </div>
              <p style={{ fontSize: 14, color: "var(--text-secondary)", marginBottom: 16, lineHeight: 1.55 }}>
                Delete encrypted <span className="mono">.enc</span> ID and selfie files older than{" "}
                <strong>{retentionDays} day(s)</strong> from the Fernet Vault? Currently{" "}
                <strong>{vaultStats?.expired_count ?? 0}</strong> file(s) qualify. This cannot be undone.
              </p>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-secondary btn-sm" disabled={purgeBusy} onClick={() => setPurgeModalOpen(false)}>
                  Cancel
                </button>
                <button type="button" className="btn btn-danger-solid btn-sm" disabled={purgeBusy} onClick={confirmPurgeVault}>
                  <Trash2 size={14} /> {purgeBusy ? "Purging..." : "Confirm Purge"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Reviewer Session Detail Modal */}
      {detailSession && (
        <div className="modal-backdrop" onClick={closeDetailModal}>
          <div className="modal-panel" role="dialog" aria-modal="true" aria-label="Case Review Workstation" onClick={(e) => e.stopPropagation()}>
            <div className="print-only" style={{ borderBottom: "2px solid #1E1342", paddingBottom: 8, marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", color: "#4C436B" }}>
                PehchaanAI · Compliance Reviewer Case Dossier
              </div>
              <div style={{ fontSize: 12, color: "#4C436B" }}>
                Exported: {new Date().toLocaleString()} · Consent Version: v1.0-DPDP
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, gap: 10 }}>
              <div style={{ minWidth: 0 }}>
                <div className="mono" style={{ fontSize: 12, color: "var(--text-muted)", wordBreak: "break-all" }}>
                  {detailSession.tracking_code} · {detailSession.id}
                </div>
                <h2 className="section-heading" style={{ marginTop: 2 }}>
                  Case Review Workstation
                </h2>
              </div>
              <div className="no-print" style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => window.print()} title="Print or save PDF dossier">
                  <Printer size={14} /> Print Dossier
                </button>
                <button type="button" className="btn btn-secondary btn-sm" aria-label="Close modal" onClick={closeDetailModal}>
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* AI Reviewer Triage Brief */}
            {aiBrief && (
              <div className="alert alert-info" style={{ flexDirection: "column", gap: 6, marginBottom: 14 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, width: "100%", flexWrap: "wrap" }}>
                  <Sparkles size={15} /> AI Reviewer Triage Brief
                  <span className="badge badge-muted" style={{ marginLeft: "auto" }}>{aiBrief.provider}</span>
                </div>
                <div>{aiBrief.executive_summary}</div>
                <div style={{ fontSize: 13 }}>
                  Recommended: <strong>{aiBrief.recommended_action.toUpperCase()}</strong> — {aiBrief.recommended_reason}
                </div>
              </div>
            )}

            {/* Key Metrics */}
            <div className="grid-3" style={{ marginBottom: 14 }}>
              <div className="card-subtle">
                <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)" }}>Verdict</div>
                <div style={{ fontWeight: 600, fontSize: 18, marginTop: 2 }}>{detailSession.verdict || "INCOMPLETE"}</div>
              </div>
              <div className="card-subtle">
                <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)" }}>Confidence / Distance</div>
                <div className="tabular" style={{ fontWeight: 600, fontSize: 18, marginTop: 2 }}>
                  {detailSession.match_confidence?.toFixed(1)}% ({detailSession.match_distance?.toFixed(4)})
                </div>
              </div>
              <div className="card-subtle">
                <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-secondary)" }}>Unified Fraud Score</div>
                <div className="tabular" style={{ fontWeight: 600, fontSize: 18, marginTop: 2 }}>{(detailSession.fraud_score || 0).toFixed(1)}/100</div>
              </div>
            </div>

            {Object.keys(breakdown).length > 0 && (
              <div className="card-subtle" style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Fraud Risk Breakdown (4 Pillars)</div>
                <div className="grid-4" style={{ gap: 10, fontSize: 13 }}>
                  {[
                    { label: "Face Match", val: breakdown.face_risk ?? 0, max: 30 },
                    { label: "Spoof / Live", val: breakdown.spoof_liveness_risk ?? 0, max: 35 },
                    { label: "Document", val: breakdown.document_risk ?? 0, max: 10 },
                    { label: "History / IP", val: breakdown.history_risk ?? 0, max: 25 },
                  ].map((b) => (
                    <div key={b.label}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 500 }}>
                        <span>{b.label}</span>
                        <span className="tabular">{b.val}/{b.max}</span>
                      </div>
                      <div className="progress-track">
                        <div
                          className={`progress-fill ${b.val / b.max >= 0.5 ? "warn" : ""}`}
                          style={{ width: `${Math.min(100, Math.round((b.val / b.max) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Applicant & Document Details */}
            <div className="card-subtle" style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Applicant, Consent &amp; Document Info</div>
              <div className="grid-2" style={{ gap: 8, fontSize: 14 }}>
                <div><span style={{ color: "var(--text-muted)" }}>Applicant:</span> <strong>{detailSession.applicant_name || "Anonymous"}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>Purpose:</span> <strong>{detailSession.purpose || "—"}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>Consent:</span> <strong>{detailSession.consent_given ? "Recorded ✓" : "Legacy / Not Set"}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>Anti-Spoof:</span> <strong>{detailSession.spoof_detected ? "Flagged ⚠" : `Clean (${detailSession.spoof_score ?? "—"})`}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>ID Type:</span> <strong>{detailSession.id_fields?.id_type || "—"}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>ID Number:</span> <span className="mono" style={{ fontWeight: 500 }}>{detailSession.id_fields?.id_number || "—"}</span></div>
                <div><span style={{ color: "var(--text-muted)" }}>OCR Name:</span> <strong>{detailSession.id_fields?.name || "—"}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>ID Valid:</span> <strong>{detailSession.id_fields?.id_valid === true ? "Valid ✓" : detailSession.id_fields?.id_valid === false ? "Invalid ✕" : "—"}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>Source:</span> <strong>{detailSession.document_source || "upload_ocr"}</strong></div>
                <div><span style={{ color: "var(--text-muted)" }}>DigiLocker:</span> <strong>{detailSession.digilocker_verified ? "Issuer Verified ✓" : detailSession.crosscheck_result?.status === "MISMATCH" ? "Mismatch / Failed ✕" : "Not Used"}</strong></div>
              </div>
            </div>

            {detailSession.digilocker_fields && !detailSession.digilocker_fields.redacted && (
              <div className="card-subtle" style={{ marginBottom: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>DigiLocker Issuer Verification &amp; Cross-Check</span>
                  <span className={`badge ${detailSession.crosscheck_result?.status === "MISMATCH" || detailSession.crosscheck_result?.signature_valid === false ? "badge-fail" : "badge-pass"}`}>
                    {detailSession.crosscheck_result?.status || (detailSession.digilocker_verified ? "VERIFIED" : "RECORDED")}
                  </span>
                </div>
                <div className="grid-2" style={{ gap: 8, fontSize: 13.5 }}>
                  <div><span style={{ color: "var(--text-muted)" }}>Issuer Name:</span> <strong>{detailSession.digilocker_fields.name || "—"}</strong></div>
                  <div><span style={{ color: "var(--text-muted)" }}>Issuer DOB:</span> <strong>{detailSession.digilocker_fields.dob || "—"}</strong></div>
                  <div><span style={{ color: "var(--text-muted)" }}>Issuer ID:</span> <span className="mono">{detailSession.digilocker_fields.id_number || "—"}</span></div>
                  <div><span style={{ color: "var(--text-muted)" }}>Signature:</span> <strong>{detailSession.crosscheck_result?.signature_valid ? "RSA-SHA256 Valid ✓" : "Invalid ✕"}</strong></div>
                </div>
                {detailSession.crosscheck_result?.warnings && detailSession.crosscheck_result.warnings.length > 0 && (
                  <div style={{ marginTop: 8, fontSize: 13, color: "var(--danger)" }}>
                    {detailSession.crosscheck_result.warnings.join(" · ")}
                  </div>
                )}
              </div>
            )}

            {/* Encrypted Evidence Vault Viewer */}
            <div className="card-subtle" style={{ marginBottom: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    Encrypted Evidence Vault
                    {evidenceLoaded && aadhaarRedacted && (
                      <span className="badge badge-pass">UIDAI 8-Digit Masked</span>
                    )}
                    {evidenceLoaded && (detailSession.id_fields?.id_type || "").toLowerCase() === "aadhaar" && !maskAadhaar && (
                      <span className="badge badge-review">Unmasked View Logged</span>
                    )}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 2 }}>
                    {detailVault.has_id || detailVault.has_selfie
                      ? `Encrypted blobs available (${detailVault.has_id ? "ID" : ""}${detailVault.has_id && detailVault.has_selfie ? " + " : ""}${detailVault.has_selfie ? "Selfie" : ""}). Viewing logs an audit event.`
                      : "No encrypted vault blobs (legacy plaintext, purged, or erased session)."}
                  </div>
                </div>
                {(detailVault.has_id || detailVault.has_selfie) && (
                  <div className="no-print" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    {(detailSession.id_fields?.id_type || "").toLowerCase() === "aadhaar" && (
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5, color: "var(--text-secondary)", cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={maskAadhaar}
                          style={{ accentColor: "var(--brand)" }}
                          onChange={(e) => {
                            const nextMask = e.target.checked;
                            setMaskAadhaar(nextMask);
                            if (evidenceLoaded) {
                              decryptEvidence(nextMask);
                            }
                          }}
                        />
                        Mask first 8 Aadhaar digits
                      </label>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={decrypting || evidenceLoaded}
                      onClick={() => decryptEvidence(maskAadhaar)}
                    >
                      <Eye size={14} /> {decrypting ? "Decrypting..." : evidenceLoaded ? "Decrypted (Logged)" : "Decrypt & View"}
                    </button>
                  </div>
                )}
              </div>

              {evidenceLoaded && (
                <div className="grid-2" style={{ marginTop: 12 }}>
                  <div className="card" style={{ padding: 12, textAlign: "center" }}>
                    <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)", marginBottom: 6 }}>ID DOCUMENT</div>
                    {idImgUrl ? <img src={idImgUrl} alt="Decrypted ID" style={{ maxWidth: "100%", maxHeight: 200, borderRadius: 8 }} /> : "Not stored"}
                  </div>
                  <div className="card" style={{ padding: 12, textAlign: "center" }}>
                    <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)", marginBottom: 6 }}>LIVE SELFIE</div>
                    {selfieImgUrl ? <img src={selfieImgUrl} alt="Decrypted Selfie" style={{ maxWidth: "100%", maxHeight: 200, borderRadius: 8 }} /> : "Not stored"}
                  </div>
                </div>
              )}
            </div>

            {/* Audit Trail */}
            <div className="card-subtle" style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Audit Trail ({detailTrail.length} events)</div>
              <div style={{ maxHeight: 155, overflowY: "auto", display: "flex", flexDirection: "column", gap: 5 }}>
                {detailTrail.map((ev) => (
                  <div key={ev.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5, borderBottom: "1px solid var(--border)", paddingBottom: 4 }}>
                    <span className="mono">{ev.event_type} <span style={{ color: "var(--text-muted)" }}>({ev.actor})</span></span>
                    <span className="tabular" style={{ color: "var(--text-muted)", flexShrink: 0 }}>{ev.timestamp ? new Date(ev.timestamp).toLocaleTimeString() : ""}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Human Review Action */}
            <div className="card-subtle">
              <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>Compliance Decision</div>
              {detailSession.review_action && (
                <div style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 8 }}>
                  Previous decision: <strong>{detailSession.review_action}</strong> by {detailSession.reviewed_by || "Agent"}
                  {detailSession.review_note ? ` — "${detailSession.review_note}"` : ""}
                </div>
              )}
              <textarea
                className="field-textarea no-print"
                placeholder="Optional compliance review note..."
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
              />
              <div className="no-print" style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-primary" style={{ flex: "1 1 110px" }} disabled={reviewBusy} onClick={() => submitReview("approved")}>
                  Approve
                </button>
                <button type="button" className="btn btn-secondary" style={{ flex: "1 1 110px" }} disabled={reviewBusy} onClick={() => submitReview("escalated")}>
                  Escalate
                </button>
                <button type="button" className="btn btn-danger" style={{ flex: "1 1 110px" }} disabled={reviewBusy} onClick={() => submitReview("rejected")}>
                  Reject
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
