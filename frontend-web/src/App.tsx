// src/App.tsx
import React, { useState } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import { Sidebar, Navbar } from "./components/Navbar";
import { AssistantDrawer } from "./components/AssistantDrawer";
import { LandingPage } from "./pages/LandingPage";
import { VerifyPage } from "./pages/VerifyPage";
import { StatusPage } from "./pages/StatusPage";
import { LoginPage, AccountPage } from "./pages/AuthPages";
import { AssistantPage } from "./pages/AssistantPage";
import { DashboardPage } from "./pages/DashboardPage";

export const App: React.FC = () => {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <AuthProvider>
      <BrowserRouter>
        <div className="enterprise-shell">
          <Sidebar menuOpen={menuOpen} setMenuOpen={setMenuOpen} />
          <div className="main-column">
            <Navbar onOpenMenu={() => setMenuOpen((prev) => !prev)} />
            <main className="workspace-main">
              <Routes>
                <Route path="/" element={<LandingPage />} />
                <Route path="/verify" element={<VerifyPage />} />
                <Route path="/status" element={<StatusPage />} />
                <Route path="/login" element={<LoginPage initialMode="login" />} />
                <Route path="/register" element={<LoginPage initialMode="register" />} />
                <Route path="/account" element={<AccountPage />} />
                <Route path="/assistant" element={<AssistantPage />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/reviewer" element={<DashboardPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </main>
            <footer className="footer">
              <span>PehchaanAI · Enterprise Real-Time Video KYC &amp; Fraud Intelligence</span>
              <span>DPDP Act 2023 Consent &amp; Encrypted Vault Ready</span>
            </footer>
          </div>
          <AssistantDrawer />
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
};

export default App;
