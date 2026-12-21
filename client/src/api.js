// Thin wrapper around the REST API. Who is acting comes from the session
// cookie the server set at sign-in (HttpOnly, so this code never sees it).

let onSignedOut = () => {};

/** Called when the server says the session has ended (expired or signed out elsewhere). */
export function setSignedOutHandler(handler) {
  onSignedOut = handler;
}

async function request(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });

  let body = null;
  try {
    body = await response.json();
  } catch {
    // No body (204) or a non-JSON response (e.g. network error page).
  }

  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/auth/")) onSignedOut();
    throw new Error(body?.message || `Request failed (${response.status})`);
  }
  return body;
}

export const api = {
  me: () => request("/auth/me"),
  demoAccounts: () => request("/auth/demo"),
  login: (username, password) =>
    request("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  logout: () => request("/auth/logout", { method: "POST" }),
  agents: () => request("/agents"),
  meta: () => request("/meta"),
  listTickets: (filters = {}) => {
    const params = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value)
    );
    const query = params.toString();
    return request(`/tickets${query ? `?${query}` : ""}`);
  },
  getTicket: (id) => request(`/tickets/${id}`),
  getHistory: (id) => request(`/tickets/${id}/history`),
  createTicket: (data) => request("/tickets", { method: "POST", body: JSON.stringify(data) }),
  assign: (id, assignee) =>
    request(`/tickets/${id}/assignee`, { method: "PATCH", body: JSON.stringify({ assignee }) }),
  changeStatus: (id, status, note) =>
    request(`/tickets/${id}/status`, { method: "PATCH", body: JSON.stringify({ status, note }) }),
  // visibility: "internal" (staff-only work note) or "public" (the requester sees it).
  addComment: (id, note, visibility) =>
    request(`/tickets/${id}/comments`, { method: "POST", body: JSON.stringify({ note, visibility }) }),
  summary: () => request("/reports/summary"),
};

/** Link to a CSV export ("tickets" or "ticket-events"), with an optional local date range. */
export function exportUrl(name, { from, to } = {}) {
  const params = new URLSearchParams(Object.entries({ from, to }).filter(([, value]) => value));
  const query = params.toString();
  return `/api/exports/${name}.csv${query ? `?${query}` : ""}`;
}

export const ROLE_LABELS = { requester: "Requester", agent: "Agent", lead: "Team lead" };
export const isStaff = (user) => user?.role === "agent" || user?.role === "lead";
