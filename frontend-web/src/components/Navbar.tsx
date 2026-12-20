// src/components/Navbar.tsx
// Enterprise layout navigation: Deep Forest Sidebar (#14251E) + White Top Bar (#FFFFFF)
// with responsive mobile drawer, live backend health pill, and account actions.
import React, { useEffect } from "react";
import { NavLink, Link, useLocation } from "react-router-dom";
import {
  ShieldCheck,
  Video,
  Search,
  Bot,
  LayoutDashboard,
  UserCircle,
  LogOut,
  Menu,
  X,
  Home,
  ArrowRight,
  Lock,
  Sun,
  Moon,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";

const ROUTE_META: Array<{ path: string; section: string; title: string }> = [
  { path: "/", section: "Platform", title: "Executive Overview" },
  { path: "/verify", section: "Verification", title: "Live Video KYC Studio" },
  { path: "/status", section: "Verification", title: "Application Status & Erasure" },
  { path: "/dashboard", section: "Operations", title: "Compliance & Fraud Portal" },
  { path: "/reviewer", section: "Operations", title: "Compliance & Fraud Portal" },
  { path: "/assistant", section: "Intelligence", title: "Compliance RAG Assistant" },
  { path: "/account", section: "Account", title: "Applicant Profile & History" },
  { path: "/login", section: "Account", title: "Sign In & Access" },
  { path: "/register", section: "Account", title: "Applicant Registration" },
];

interface ShellNavProps {
  menuOpen: boolean;
  setMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export const Sidebar: React.FC<ShellNavProps> = ({ menuOpen, setMenuOpen }) => {
  const { user, health, isReviewer, refreshHealth } = useAuth();
  const location = useLocation();

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname, setMenuOpen]);

  const allHealthy = Boolean(
    health && health.redis && health.database !== false && health.tesseract !== false
  );

  return (
    <>
      <div
        className={`sidebar-backdrop ${menuOpen ? "open" : ""}`}
        onClick={() => setMenuOpen(false)}
        aria-hidden="true"
      />
      <aside className={`sidebar ${menuOpen ? "open" : ""}`} aria-label="Main navigation">
        <div className="sidebar-brand">
          <Link to="/" className="sidebar-brand-link">
            <div className="sidebar-logo">
              <ShieldCheck size={19} />
            </div>
            <div>
              <span className="sidebar-title">PehchaanAI</span>
              <span className="sidebar-sub">Identity Intelligence</span>
            </div>
          </Link>

          <button
            type="button"
            className="sidebar-close-btn"
            aria-label="Close navigation menu"
            onClick={() => setMenuOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <nav className="sidebar-nav">
          <div>
            <div className="sidebar-group-label">Verification</div>
            <div className="sidebar-links">
              <NavLink to="/" end className={({ isActive }) => `sidebar-link ${isActive ? "active" : ""}`}>
                <Home size={16} />
                <span>Overview</span>
              </NavLink>
              <NavLink to="/verify" className={({ isActive }) => `sidebar-link ${isActive ? "active" : ""}`}>
                <Video size={16} />
                <span>Live Video KYC</span>
              </NavLink>
              <NavLink to="/status" className={({ isActive }) => `sidebar-link ${isActive ? "active" : ""}`}>
                <Search size={16} />
                <span>Track &amp; Privacy</span>
              </NavLink>
            </div>
          </div>

          <div>
            <div className="sidebar-group-label">Compliance &amp; AI</div>
            <div className="sidebar-links">
              <NavLink
                to="/dashboard"
                className={({ isActive }) =>
                  `sidebar-link ${isActive || location.pathname === "/reviewer" ? "active" : ""}`
                }
              >
                <LayoutDashboard size={16} />
                <span>Reviewer Portal</span>
              </NavLink>
              <NavLink to="/assistant" className={({ isActive }) => `sidebar-link ${isActive ? "active" : ""}`}>
                <Bot size={16} />
                <span>AI Compliance Desk</span>
              </NavLink>
            </div>
          </div>

          <div>
            <div className="sidebar-group-label">Identity Access</div>
            <div className="sidebar-links">
              {user ? (
                <NavLink to="/account" className={({ isActive }) => `sidebar-link ${isActive ? "active" : ""}`}>
                  <UserCircle size={16} />
                  <span>My Account</span>
                </NavLink>
              ) : (
                <NavLink
                  to={isReviewer ? "/dashboard" : "/login"}
                  className={({ isActive }) =>
                    `sidebar-link ${isActive || location.pathname === "/register" ? "active" : ""}`
                  }
                >
                  <Lock size={16} />
                  <span>Sign In / Register</span>
                </NavLink>
              )}
            </div>
          </div>
        </nav>

        <div className="sidebar-footer">
          <div
            className="sidebar-health-box"
            role="button"
            tabIndex={0}
            onClick={() => refreshHealth?.()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") refreshHealth?.();
            }}
            title={
              health
                ? `API v${health.version} | Redis: ${health.redis ? "OK" : "Down"} | PostgreSQL: ${health.database === false ? "Down" : "OK"} | Tesseract OCR: ${health.tesseract === false ? "Missing" : "OK"} | AI: ${health.ai_mode || "local-grounded"}`
                : "Checking backend services..."
            }
          >
            <div className="sidebar-health-top">
              <span className={allHealthy ? "dot-ok" : "dot-warn"} />
              <span>
                {!health
                  ? "Checking System..."
                  : allHealthy
                    ? "Platform Operational"
                    : "Degraded Service"}
              </span>
            </div>
            <div className="sidebar-health-meta">
              {health
                ? `v${health.version} · Redis ${health.redis ? "OK" : "Off"} · DB ${health.database === false ? "Off" : "OK"}`
                : "Pinging FastAPI telemetry..."}
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};

export const Navbar: React.FC<{
  onOpenMenu?: () => void;
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
}> = ({ onOpenMenu, theme = "light", onToggleTheme }) => {
  const { user, health, isReviewer, logout, refreshHealth } = useAuth();
  const location = useLocation();

  const meta =
    ROUTE_META.find((r) => r.path === location.pathname) ||
    { section: "Platform", title: "PehchaanAI Workspace" };

  const allHealthy = Boolean(
    health && health.redis && health.database !== false && health.tesseract !== false
  );

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="nav-toggle"
          aria-label="Open navigation menu"
          onClick={() => onOpenMenu?.()}
        >
          <Menu size={18} />
        </button>

        <div className="topbar-breadcrumb">
          <span className="topbar-section">{meta.section}</span>
          <span className="topbar-divider">/</span>
          <span className="topbar-page">{meta.title}</span>
        </div>
      </div>

      <div className="topbar-right">
        <span
          className="health-pill topbar-hide-sm"
          onClick={() => refreshHealth?.()}
          title={
            health
              ? `API v${health.version} | Redis: ${health.redis ? "OK" : "Down"} | PostgreSQL: ${health.database === false ? "Down" : "OK"} | Tesseract OCR: ${health.tesseract === false ? "Missing" : "OK"} | AI: ${health.ai_mode || "local-grounded"} (Click to recheck)`
              : "Checking backend services..."
          }
        >
          <span className={allHealthy ? "dot-ok" : "dot-warn"} />
          {!health
            ? "Checking..."
            : !health.redis
              ? "API Live (No Redis)"
              : health.database === false
                ? "DB Offline"
                : health.tesseract === false
                  ? "Tesseract Missing"
                  : "All Systems Live"}
        </span>

        {location.pathname !== "/verify" && (
          <Link to="/verify" className="btn btn-primary btn-sm topbar-hide-sm">
            Start KYC <ArrowRight size={13} />
          </Link>
        )}

        {onToggleTheme && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Switch to Light mode" : "Switch to Dark mode"}
            title={theme === "dark" ? "Switch to Light mode" : "Switch to Dark mode"}
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
            <span className="topbar-hide-sm">{theme === "dark" ? "Light" : "Dark"}</span>
          </button>
        )}

        {user ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <NavLink to="/account" className="btn btn-secondary btn-sm">
              <UserCircle size={14} /> {user.full_name.split(" ")[0]}
            </NavLink>
            <button type="button" className="btn btn-secondary btn-sm" onClick={logout} title="Sign Out">
              <LogOut size={14} />
            </button>
          </div>
        ) : (
          <NavLink to={isReviewer ? "/dashboard" : "/login"} className="btn btn-secondary btn-sm">
            {isReviewer ? "Reviewer Active" : "Sign In"}
          </NavLink>
        )}
      </div>
    </header>
  );
};
