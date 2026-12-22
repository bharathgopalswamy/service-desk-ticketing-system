import { useEffect, useState } from "react";

// Shared by the knowledge base, ticket and new-ticket pages.

export const CATEGORIES = ["Hardware", "Software", "Network", "Access", "Email", "Other"];

/** "Staff only" or "Everyone", plus "Archived" when it is. */
export function ArticleBadges({ article }) {
  return (
    <>
      <span className="badge">{article.category}</span>
      {article.audience === "internal"
        ? <span className="badge badge-internal">Staff only</span>
        : <span className="badge badge-public">Everyone</span>}
      {article.status === "archived" && <span className="badge badge-archived">Archived</span>}
    </>
  );
}

/** Waits until typing pauses before using a value (so search doesn't run on every key). */
export function useDebounced(value, ms = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}
