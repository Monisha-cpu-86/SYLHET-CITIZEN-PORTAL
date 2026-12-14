import { useState } from "react";
import "./assistant.css";

export default function AssistantWidget({ audience = "citizen" }) {
  const isAdmin = audience === "admin";
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: isAdmin
        ? "Hi, I’m Civic Pulse AI, created by Monishar Kar Tithi and her engineering team. I can help you explore current SCC report totals, statuses, categories, and wards from the live database."
        : "Hi, I’m Civic Pulse AI, created by Monishar Kar Tithi and her engineering team. I can help you use CivicPulse Sylhet or find live information about reports available to your account.",
    },
  ]);
  const [busy, setBusy] = useState(false);

  async function sendQuestion(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setMessages((current) => [...current, { role: "user", text }, { role: "assistant", text: "" }]);
    setQuestion("");
    setBusy(true);

    function updateLastAssistant(update) {
      setMessages((current) => {
        const lastIndex = current.length - 1;
        const last = current[lastIndex];
        if (last?.role !== "assistant") return current;
        return [
          ...current.slice(0, lastIndex),
          { ...last, text: update(last.text) },
        ];
      });
    }

    try {
      const response = await fetch("/api/assistant/chat", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Request failed (${response.status}).`);
      }
      if (response.headers.get("content-type")?.includes("application/json")) {
        const body = await response.json();
        if (typeof body.reply !== "string") throw new Error("The server returned an invalid assistant response.");
        updateLastAssistant(() => body.reply);
        return;
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("The server did not start a response stream.");
      const decoder = new TextDecoder();
      let buffer = "";

      function processFrame(line) {
        if (!line.trim()) return;
        const frame = JSON.parse(line);
        if (frame.reset) updateLastAssistant(() => "");
        if (typeof frame.token === "string") updateLastAssistant((current) => current + frame.token);
        if (frame.error) throw new Error(frame.error);
      }

      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        lines.forEach(processFrame);
        if (done) break;
      }
      if (buffer.trim()) processFrame(buffer);
    } catch (error) {
      updateLastAssistant((current) => `${current}${current ? "\n\n" : ""}I couldn’t finish that response: ${error.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="civic-assistant">
      {open && (
        <section className="assistant-panel" aria-label="Civic Pulse AI chat">
          <header className="assistant-header">
            <div><strong>Civic Pulse AI</strong><small>{isAdmin ? "Live SCC report insights" : "Grounded in your live report data"}</small></div>
            <button type="button" aria-label="Close Civic Pulse AI" onClick={() => setOpen(false)}>×</button>
          </header>
          <div className="assistant-messages" aria-live="polite">
            {messages.map((entry, index) => (
              <p className={`assistant-message assistant-${entry.role}`} key={`${entry.role}-${index}`}>{entry.text}</p>
            ))}
            {busy && <p className="assistant-message assistant-assistant" role="status">Thinking through your question…</p>}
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
