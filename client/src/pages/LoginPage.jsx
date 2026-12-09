import { useEffect, useState } from "react";
import { api, ROLE_LABELS } from "../api.js";

/** What each demo role can do, shown next to the demo accounts. */
const ROLE_HINTS = {
  requester: "raises tickets and sees only their own",
  agent: "works the queue; changes tickets assigned to them",
  lead: "assigns anyone, changes any ticket",
};

export function LoginPage({ onSignedIn, notice }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState({ accounts: [], password: null });

  useEffect(() => {
    let cancelled = false;
    api.demoAccounts().then((d) => !cancelled && setDemo(d)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function signIn(name, pass) {
    setBusy(true);
    setError("");
    try {
      const { user } = await api.login(name, pass);
      onSignedIn(user);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <div className="card login-card">
        <h1>Service Desk</h1>
        <p className="muted">Sign in to raise or work tickets.</p>
        {notice && <p className="notice" role="status">{notice}</p>}

        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            signIn(username.trim(), password);
          }}
        >
          <label htmlFor="username">Username</label>
          <input id="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {error && <p role="alert" className="error">{error}</p>}
          <button type="submit" className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>

        {demo.accounts.length > 0 && (
          <section className="demo-accounts" aria-label="Demo accounts">
            <h2>Demo accounts</h2>
            <p className="muted small">Fictional users. Password for all: <code>{demo.password}</code></p>
            <ul>
              {demo.accounts.map((a) => (
                <li key={a.username}>
                  <button type="button" disabled={busy} onClick={() => signIn(a.username, demo.password)}>
                    Sign in as {a.displayName}
                  </button>
                  <span className="muted small">
                    {ROLE_LABELS[a.role]}: {ROLE_HINTS[a.role]}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}
