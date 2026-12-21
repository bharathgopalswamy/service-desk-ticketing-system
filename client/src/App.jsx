import { useCallback, useEffect, useState } from "react";
import { api, isStaff, ROLE_LABELS, setSignedOutHandler } from "./api.js";
import { QueuePage } from "./pages/QueuePage.jsx";
import { TicketPage } from "./pages/TicketPage.jsx";
import { NewTicketPage } from "./pages/NewTicketPage.jsx";
import { ReportsPage } from "./pages/ReportsPage.jsx";
import { LoginPage } from "./pages/LoginPage.jsx";
import { KnowledgePage } from "./pages/KnowledgePage.jsx";
import { SlaPolicyContext } from "./slaPolicy.js";

// Minimal hash router: #/queue, #/tickets/12, #/new, #/reports,
// #/kb, #/kb/5, #/kb/5/edit, #/kb/new?from=12
export function parseHash(hash) {
  const [path, query = ""] = hash.replace(/^#/, "").split("?");
  const [, page = "queue", second, third] = path.split("/");
  const id = /^\d+$/.test(second ?? "") ? Number(second) : null;
  const from = Number(new URLSearchParams(query).get("from"));
  return {
    page: page || "queue",
    id,
    action: (id ? third : second) ?? null,
    fromTicketId: Number.isInteger(from) && from > 0 ? from : null,
  };
}

export function App() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  // undefined = still checking the session, null = signed out
  const [user, setUser] = useState(undefined);
  const [notice, setNotice] = useState("");
  // SLA calendars from the API; null while loading.
  const [slaPolicy, setSlaPolicy] = useState(null);

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  useEffect(() => {
    api.me().then(({ user }) => setUser(user)).catch(() => setUser(null));
    api.meta().then((meta) => setSlaPolicy(meta.sla ?? { calendars: {} })).catch(() => setSlaPolicy({ calendars: {} }));
    // Any 401 later on (session expired) brings the sign-in page back.
    setSignedOutHandler(() => {
      setNotice("Your session has ended. Please sign in again.");
      setUser(null);
    });
  }, []);

  const go = (path) => {
    window.location.hash = path;
  };

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setNotice("");
      setUser(null);
      window.location.hash = "/queue";
    }
  }, []);

  if (user === undefined || slaPolicy === null) return <p className="muted center">Loading…</p>;
  if (user === null) {
    return (
      <LoginPage
        notice={notice}
        onSignedIn={(u) => {
          setNotice("");
          setUser(u);
        }}
      />
    );
  }

  const staff = isStaff(user);
  const nav = staff
    ? [["queue", "Queue"], ["new", "New ticket"], ["kb", "Knowledge base"], ["reports", "Reports"]]
    : [["queue", "My tickets"], ["new", "New ticket"], ["kb", "Knowledge base"]];
  // A requester who opens #/reports gets their tickets instead.
  const page = !staff && route.page === "reports" ? "queue" : route.page;

  return (
    <SlaPolicyContext.Provider value={slaPolicy}>
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">Service Desk</div>
        <nav aria-label="Main">
          {nav.map(([key, label]) => (
            <a
              key={key}
              href={`#/${key}`}
              className={page === key ? "active" : undefined}
              aria-current={page === key ? "page" : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="account">
          <span>
            <strong>{user.displayName}</strong>
            <span className="muted small"> · {ROLE_LABELS[user.role]}</span>
          </span>
          <button type="button" className="link-light" onClick={signOut}>Sign out</button>
        </div>
      </aside>

      <main className="content">
        {page === "tickets" && route.id ? (
          <TicketPage key={route.id} ticketId={route.id} user={user} onBack={() => go("/queue")} />
        ) : page === "new" ? (
          <NewTicketPage user={user} onCreated={(id) => go(`/tickets/${id}`)} />
        ) : page === "kb" ? (
          <KnowledgePage user={user} id={route.id} action={route.action} fromTicketId={route.fromTicketId} go={go} />
        ) : page === "reports" ? (
          <ReportsPage />
        ) : (
          <QueuePage user={user} onOpenTicket={(id) => go(`/tickets/${id}`)} />
        )}
      </main>
    </div>
    </SlaPolicyContext.Provider>
  );
}
