// src/components/AssistantDrawer.tsx
// Persistent floating PehchaanAI RAG assistant accessible from every page.
// Includes auto-scroll, pulsing typing indicator, and Escape-key dismissal.
import React, { useEffect, useState } from "react";
import { Bot, Send, X, Sparkles } from "lucide-react";
import { apiRequest } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { TypingBubble, useChatAutoScroll } from "./ChatUi";
import type { AiChatResponse } from "../types/kyc";

interface ChatMsg {
  role: "user" | "bot";
  text: string;
  meta?: string;
}

const QUICK_PROMPTS = [
  "Why does blink liveness require 2 blinks?",
  "Which Indian IDs & validations are supported?",
  "How are my selfie and ID encrypted?",
];

export const AssistantDrawer: React.FC = () => {
  const { activeSessionId } = useAuth();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      role: "bot",
      text: "Hello. Ask me about live Video KYC checks, Aadhaar/PAN validation, fraud risk scoring, or vault encryption.",
      meta: "Grounded RAG",
    },
  ]);

  const messagesRef = useChatAutoScroll<HTMLDivElement>([messages.length, sending, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const ask = async (questionText: string) => {
    const q = questionText.trim();
    if (!q || sending) return;

    setMessages((prev) => [...prev, { role: "user", text: q }]);
    setInput("");
    setSending(true);

    try {
      const res = await apiRequest<AiChatResponse>("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, session_id: activeSessionId || undefined }),
      });
      setMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: res.answer,
          meta: `${res.provider} · Sources: ${res.citations.join(", ")}`,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: "bot", text: `Could not reach AI Assistant: ${(err as Error).message}` },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {open && (
        <div className="ai-drawer" role="dialog" aria-label="PehchaanAI Assistant">
          <div
            style={{
              padding: "13px 16px",
              borderBottom: "1px solid var(--border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              background: "var(--drawer-header-bg)",
              color: "#FFFFFF",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
              <Sparkles size={16} color="#DDD6FE" />
              <div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>PehchaanAI Compliance Desk</div>
                <div style={{ fontSize: 12, color: "#EDE9FE" }}>
                  {activeSessionId ? `Context: ${activeSessionId.slice(0, 8)}` : "Grounded Documentation RAG"}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="sidebar-close-btn"
              style={{ display: "inline-flex", color: "#FFFFFF", borderColor: "rgba(255,255,255,0.24)" }}
              aria-label="Close AI assistant"
              onClick={() => setOpen(false)}
            >
              <X size={14} />
            </button>
          </div>

          <div className="ai-messages" ref={messagesRef}>
            {messages.map((m, idx) => (
              <div key={idx} className={`ai-bubble ${m.role}`}>
                <div>{m.text}</div>
                {m.meta && (
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 6 }}>{m.meta}</div>
                )}
              </div>
            ))}
            {sending && <TypingBubble />}
            {messages.length === 1 && !sending && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: 13, fontWeight: 500, textAlign: "left", height: "auto", padding: "6px 10px", whiteSpace: "normal" }}
                    onClick={() => ask(q)}
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              ask(input);
            }}
            style={{
              padding: 10,
              borderTop: "1px solid var(--border)",
              display: "flex",
              gap: 8,
              background: "var(--bg-subtle)",
            }}
          >
            <input
              className="field-input"
              style={{ minHeight: 38 }}
              placeholder="Ask about verification or status..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={sending}
            />
            <button type="submit" className="btn btn-primary btn-sm" style={{ height: 38 }} disabled={sending || !input.trim()}>
              <Send size={14} />
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        className="ai-fab no-print"
        aria-label={open ? "Hide AI assistant" : "Open PehchaanAI assistant"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Bot size={17} color="#EDE9FE" />
        <span>{open ? "Close Assistant" : "Ask Compliance AI"}</span>
      </button>
    </>
  );
};
