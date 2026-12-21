import { useEffect, useState } from "react";
import { api, isStaff } from "../api.js";
import { ArticleBadges, useDebounced } from "../components/Knowledge.jsx";

const CATEGORIES = ["Hardware", "Software", "Network", "Access", "Email", "Other"];
const LEVELS = ["High", "Medium", "Low"];

// Mirrors the server's matrix so the requester sees the priority before submitting.
const MATRIX = {
  High: { High: "P1", Medium: "P2", Low: "P3" },
  Medium: { High: "P2", Medium: "P3", Low: "P4" },
  Low: { High: "P3", Medium: "P4", Low: "P4" },
};

const EMPTY = {
  title: "",
  description: "",
  category: "Software",
  requesterEmail: "",
  impact: "Medium",
  urgency: "Medium",
};

/**
 * Self-service: while someone types a title, up to three matching articles
 * are shown with their steps, so a known problem can be fixed without a
 * ticket. Same matching rule as an agent's suggestions; requesters only
 * ever get public articles (the API filters them).
 */
function ArticleSuggestions({ title, category }) {
  // Results with the words they were for, so stale results are never shown.
  const [found, setFound] = useState({ query: "", list: [] });
  const query = useDebounced(title.trim(), 350);
  const searching = query.length >= 4;

  useEffect(() => {
    if (!searching) return undefined;
    let cancelled = false;
    api.suggestForDraft({ title: query, category })
      .then((list) => !cancelled && setFound({ query, list: Array.isArray(list) ? list : [] }))
      .catch(() => !cancelled && setFound({ query, list: [] }));
    return () => {
      cancelled = true;
    };
  }, [query, category, searching]);

  const articles = searching && found.query === query ? found.list : [];
  if (!articles.length) return null;
  return (
    <aside className="kb-suggest" aria-label="Articles that might help" data-testid="kb-suggestions">
      <strong>These articles might solve it</strong>
      {articles.map((a) => (
        <details key={a.id}>
          <summary>{a.title} <ArticleBadges article={a} /></summary>
          <p className="muted small pre-line">{a.symptoms}</p>
          <p className="pre-line">{a.resolution}</p>
        </details>
      ))}
      <span className="muted small">Still stuck? Carry on and create the ticket.</span>
    </aside>
  );
}

export function NewTicketPage({ user, onCreated }) {
  const staff = isStaff(user);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const update = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      // A requester's tickets are always in their own name (the server enforces this too).
      const data = staff ? form : { ...form, requesterEmail: undefined };
      const ticket = await api.createTicket(data);
      onCreated(ticket.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <header className="page-header">
        <h1>New ticket</h1>
        <p className="muted">
          Priority is calculated from impact × urgency — currently{" "}
          <strong data-testid="priority-preview">{MATRIX[form.impact][form.urgency]}</strong>.
        </p>
      </header>

      <form className="card form" onSubmit={submit}>
        <label htmlFor="title">Title</label>
        <input id="title" value={form.title} onChange={update("title")} required minLength={5} maxLength={120} />
        <ArticleSuggestions title={form.title} category={form.category} />

        <label htmlFor="description">Description</label>
        <textarea
          id="description"
          rows={4}
          value={form.description}
          onChange={update("description")}
          required
          minLength={10}
        />

        {staff ? (
          <>
            <label htmlFor="requesterEmail">Requester email</label>
            <input
              id="requesterEmail"
              type="email"
              value={form.requesterEmail}
              onChange={update("requesterEmail")}
              placeholder="Who is this ticket for?"
              required
            />
          </>
        ) : (
          <p className="muted small">Requester: you ({user?.email})</p>
        )}

        <div className="form-row">
          <div>
            <label htmlFor="category">Category</label>
            <select id="category" value={form.category} onChange={update("category")}>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="impact">Impact</label>
            <select id="impact" value={form.impact} onChange={update("impact")}>
              {LEVELS.map((l) => <option key={l}>{l}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="urgency">Urgency</label>
            <select id="urgency" value={form.urgency} onChange={update("urgency")}>
              {LEVELS.map((l) => <option key={l}>{l}</option>)}
            </select>
          </div>
        </div>

        {error && <p role="alert" className="error">{error}</p>}

        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Creating…" : "Create ticket"}
        </button>
      </form>
    </section>
  );
}
