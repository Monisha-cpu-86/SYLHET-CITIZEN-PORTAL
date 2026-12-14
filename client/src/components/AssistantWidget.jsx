import { useState } from "react";
import "./assistant.css";

export default function AssistantWidget() {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: "Hi, I’m Civic Pulse AI, created by Monishar Kar Tithi and her engineering team. I can help you use CivicPulse Sylhet or find live information about reports available to your account.",
    },
  ]);
  const [busy, setBusy] = useState(false);

  async function sendQuestion(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setMessages((current) => [...current, { role: "user", text }]);
    setQuestion("");
    setBusy(true);
    try {
      const response = await fetch("/api/assistant/chat", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || `Request failed (${response.status}).`);
      setMessages((current) => [...current, { role: "assistant", text: body.reply }]);
    } catch (error) {
      setMessages((current) => [...current, { role: "assistant", text: `I couldn’t answer that just now: ${error.message}` }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="civic-assistant">
      {open && (
        <section className="assistant-panel" aria-label="Civic Pulse AI chat">
          <header className="assistant-header">
            <div><strong>Civic Pulse AI</strong><small>Grounded in your live report data</small></div>
            <button type="button" aria-label="Close Civic Pulse AI" onClick={() => setOpen(false)}>×</button>
          </header>
          <div className="assistant-messages" aria-live="polite">
            {messages.map((entry, index) => (
              <p className={`assistant-message assistant-${entry.role}`} key={`${entry.role}-${index}`}>{entry.text}</p>
            ))}
            {busy && <p className="assistant-message assistant-assistant" role="status">Checking the live database…</p>}
          </div>
          <form className="assistant-form" onSubmit={sendQuestion}>
            <label className="sr-only" htmlFor="civic-assistant-question">Ask Civic Pulse AI</label>
            <input id="civic-assistant-question" maxLength="500" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask a question..." disabled={busy} />
            <button className="button button-primary" type="submit" disabled={busy || !question.trim()}>Send</button>
          </form>
        </section>
      )}
      <button className="assistant-launcher" type="button" aria-expanded={open} onClick={() => setOpen((visible) => !visible)}>
        {open ? "Close assistant" : "Ask Civic Pulse AI"}
      </button>
    </aside>
  );
}
