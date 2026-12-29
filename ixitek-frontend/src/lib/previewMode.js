// previewMode — staff-only preview of unpublished catalog products.
// Turned on from the admin panel (?preview=1) or the bar on the transceiver
// pages and kept for this browser tab. It only chooses which API the catalog
// reads from; the server decides who may see drafts.
import { useSyncExternalStore } from "react";

const KEY = "ixitek_catalog_preview_v1";
const listeners = new Set();

function initial() {
  if (typeof window === "undefined") return false;
  try {
    if (new URLSearchParams(window.location.search).get("preview") === "1") sessionStorage.setItem(KEY, "1");
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
let on = initial();

export const isPreview = () => on;

export function setPreview(value) {
  on = Boolean(value);
  try {
    if (on) sessionStorage.setItem(KEY, "1");
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
  listeners.forEach((fn) => fn());
}

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const usePreview = () => useSyncExternalStore(subscribe, isPreview, () => false);
