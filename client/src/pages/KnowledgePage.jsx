import { useEffect, useState } from "react";
import { api, isStaff } from "../api.js";
import { formatDateTime } from "../sla.js";
import { ArticleBadges, CATEGORIES, useDebounced } from "../components/Knowledge.jsx";

function usedOn(count) {
  return count === 1 ? "Used on 1 ticket" : `Used on ${count} tickets`;
}

function ArticleList({ user, go }) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [results, setResults] = useState(null);
  const [error, setError] = useState("");
  const query = useDebounced(q);

  useEffect(() => {
    let cancelled = false;
    api.searchArticles({ q: query.trim(), category })
      .then((list) => !cancelled && (setResults(list), setError("")))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [query, category]);

  return (
    <section>
      <header className="page-header kb-header">
        <div>
          <h1>Knowledge base</h1>
          <p className="muted">
            {isStaff(user)
              ? "Known problems and the steps that fix them. Link an article to a ticket when you use it."
              : "Answers to common problems. Try these before raising a ticket."}
          </p>
        </div>
        {isStaff(user) && <a className="button primary" href="#/kb/new">New article</a>}
      </header>

      <div className="filters" role="search">
        <label className="grow">
          Search
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. printer jam, shared drive, wifi" />
        </label>
        <label>
          Category
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All</option>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
      </div>

      {error && <p role="alert" className="error">{error}</p>}
      {results === null ? (
        <p className="muted">Loading…</p>
      ) : results.length === 0 ? (
        <p className="card empty">No articles match{q.trim() ? ` "${q.trim()}"` : ""}.</p>
      ) : (
        <ul className="article-list" aria-label="Articles">
          {results.map((a) => (
            <li key={a.id} className={`card${a.status === "archived" ? " archived" : ""}`}>
              <button type="button" className="link article-title" onClick={() => go(`/kb/${a.id}`)}>{a.title}</button>
              <div className="meta-row"><ArticleBadges article={a} /></div>
              <p className="muted small">
                {usedOn(a.linkCount)}
                {a.matched?.length > 0 && <> · matched: {a.matched.join(", ")}</>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ArticleView({ id, user, go }) {
  const [article, setArticle] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.getArticle(id).then((a) => !cancelled && setArticle(a)).catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function setStatus(status) {
    setBusy(true);
    try {
      setArticle(await api.setArticleStatus(id, status));
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (error && !article) return <p role="alert" className="error">{error}</p>;
  if (!article) return <p className="muted">Loading…</p>;
  const staff = isStaff(user);

  return (
    <section>
      <button type="button" className="link" onClick={() => go("/kb")}>← Back to knowledge base</button>
      <header className="page-header">
        <h1>{article.title}</h1>
        <div className="meta-row"><ArticleBadges article={article} /></div>
      </header>
      {error && <p role="alert" className="error">{error}</p>}
      {article.status === "archived" && (
        <p className="notice">This article is archived: it is out of date and is no longer suggested.</p>
      )}

      <div className="card article-body">
        <h2>Symptoms</h2>
        <p className="pre-line">{article.symptoms}</p>
        <h2>How to fix it</h2>
        <p className="pre-line" data-testid="article-resolution">{article.resolution}</p>
      </div>

      <div className="card">
        <dl>
          <dt>Used on</dt><dd>{usedOn(article.linkCount).replace("Used on ", "")}</dd>
          {staff && article.sourceTicketId && (
            <><dt>Written from</dt><dd><a href={`#/tickets/${article.sourceTicketId}`}>Ticket #{article.sourceTicketId}</a></dd></>
          )}
          <dt>Last updated</dt><dd>{formatDateTime(article.updatedAt)} by {article.updatedBy} (version {article.version})</dd>
        </dl>
        {(article.permissions?.edit || article.permissions?.archive) && (
          <div className="button-row kb-actions">
            {article.permissions.edit && <a className="button" href={`#/kb/${article.id}/edit`}>Edit</a>}
            {article.permissions.archive && (
              article.status === "archived"
                ? <button type="button" disabled={busy} onClick={() => setStatus("published")}>Restore</button>
                : <button type="button" disabled={busy} onClick={() => setStatus("archived")}>Archive</button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

const EMPTY = { title: "", category: "Software", audience: "internal", symptoms: "", resolution: "" };

/** The resolution note of the ticket's latest move to Resolved (a good first draft of the steps). */
export function resolutionNote(history) {
  const resolved = history.filter((e) => e.type === "status_change" && e.toValue === "Resolved" && e.note);
  return resolved.length ? resolved[resolved.length - 1].note : "";
}

function ArticleEditor({ id, fromTicketId, go }) {
  const editing = id != null;
  const [form, setForm] = useState(editing || fromTicketId ? null : EMPTY);
  const [version, setVersion] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (editing) {
      api.getArticle(id)
        .then((a) => {
          if (cancelled) return;
          setForm({ title: a.title, category: a.category, audience: a.audience, symptoms: a.symptoms, resolution: a.resolution });
          setVersion(a.version);
        })
        .catch((err) => !cancelled && setError(err.message));
    } else if (fromTicketId) {
      // Start from the ticket: its title, category, description and resolution note.
      Promise.all([api.getTicket(fromTicketId), api.getHistory(fromTicketId)])
        .then(([ticket, history]) => {
          if (cancelled) return;
          setForm({
            ...EMPTY, title: ticket.title, category: ticket.category,
            symptoms: ticket.description, resolution: resolutionNote(history),
          });
        })
        .catch((err) => !cancelled && (setError(err.message), setForm(EMPTY)));
    }
    return () => {
      cancelled = true;
    };
  }, [editing, id, fromTicketId]);

  if (!form) return error ? <p role="alert" className="error">{error}</p> : <p className="muted">Loading…</p>;
  const update = (field) => (e) => setForm({ ...form, [field]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const saved = editing
        ? await api.updateArticle(id, form)
        : await api.createArticle({ ...form, ...(fromTicketId ? { sourceTicketId: fromTicketId } : {}) });
      go(`/kb/${saved.id}`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <section>
      <button type="button" className="link" onClick={() => go(editing ? `/kb/${id}` : fromTicketId ? `/tickets/${fromTicketId}` : "/kb")}>
        ← Cancel
      </button>
      <header className="page-header">
        <h1>{editing ? "Edit article" : "New article"}</h1>
        <p className="muted">
          {editing
            ? `Version ${version}. Saving makes a new version; tickets already linked keep the link.`
            : fromTicketId
              ? `Written from ticket #${fromTicketId}, which will be linked to it. Remove names and anything personal before saving.`
              : "Describe what people see, then the steps that fix it."}
        </p>
      </header>

      <form className="card form" onSubmit={submit}>
        <label htmlFor="kb-title">Title</label>
        <input id="kb-title" value={form.title} onChange={update("title")} required minLength={5} maxLength={120} />

        <label htmlFor="kb-category">Category</label>
        <select id="kb-category" value={form.category} onChange={update("category")}>
          {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </select>

        <fieldset className="note-kind">
          <legend>Who can read it</legend>
          {[
            ["internal", "Staff only", "For agents: may need admin rights or name internal systems."],
            ["public", "Everyone", "Requesters can read it, and it is suggested while they raise a ticket."],
          ].map(([value, label, hint]) => (
            <label key={value} className={`note-kind-option${form.audience === value ? " selected" : ""}`}>
              <input type="radio" name="audience" value={value} checked={form.audience === value} onChange={update("audience")} />
              <span><strong>{label}</strong><span className="muted small">{hint}</span></span>
            </label>
          ))}
        </fieldset>

        <label htmlFor="kb-symptoms">Symptoms (what the person sees)</label>
        <textarea id="kb-symptoms" rows={3} value={form.symptoms} onChange={update("symptoms")} required minLength={10} maxLength={2000} />

        <label htmlFor="kb-resolution">How to fix it (one step per line)</label>
        <textarea id="kb-resolution" rows={7} value={form.resolution} onChange={update("resolution")} required minLength={10} maxLength={4000} />

        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Saving…" : editing ? "Save changes" : "Publish article"}
        </button>
      </form>
    </section>
  );
}

/** #/kb (list), #/kb/12 (article), #/kb/new (?from=<ticket>), #/kb/12/edit */
export function KnowledgePage({ user, id, action, fromTicketId, go }) {
  const staff = isStaff(user);
  if (staff && action === "new") return <ArticleEditor key={`new-${fromTicketId}`} fromTicketId={fromTicketId} go={go} />;
  if (staff && id && action === "edit") return <ArticleEditor key={`edit-${id}`} id={id} go={go} />;
  if (id) return <ArticleView key={id} id={id} user={user} go={go} />;
  return <ArticleList user={user} go={go} />;
}
