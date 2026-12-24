// useNeedsAction — live "waiting for staff" counts per admin section, for the
// reminder dots in the admin navigation. Refreshes on page change, after any
// saved change, when the tab is opened again, and once a minute.
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { apiFetch, WRITE_EVENT } from "./api.js";

const POLL_MS = 60 * 1000;

export function useNeedsAction() {
  const [counts, setCounts] = useState({});
  const { pathname } = useLocation();

  useEffect(() => {
    let ctrl;
    const load = () => {
      if (document.hidden) return;
      ctrl?.abort();
      ctrl = new AbortController();
      apiFetch("/api/admin/attention", { signal: ctrl.signal })
        .then((d) => setCounts(d.counts || {}))
        .catch(() => {}); // the dots are only a reminder: keep the last known state
    };
    load();
    const timer = setInterval(load, POLL_MS);
    window.addEventListener(WRITE_EVENT, load);
    document.addEventListener("visibilitychange", load);
    return () => {
      ctrl?.abort();
      clearInterval(timer);
      window.removeEventListener(WRITE_EVENT, load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [pathname]);

  return counts;
}
