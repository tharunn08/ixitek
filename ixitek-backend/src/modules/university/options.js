// options.js — University settings (Admin → Ixitek University → Settings) with
// safe limits. Values live in the shared `settings` table under `university.`.
const settings = require("../../core/settings.js");
const { validation } = require("../../core/errors.js");

const DEFS = {
  enrollment_open: { type: "bool", def: true },
  pass_percent: { type: "int", def: 80, min: 1, max: 100, label: "Pass mark" },
  watch_percent: { type: "int", def: 90, min: 1, max: 100, label: "Watch requirement" },
  max_upload_mb: { type: "int", def: 2048, min: 10, max: 20480, label: "Largest video file" },
  max_sessions: { type: "int", def: 1, min: 1, max: 5, label: "Devices at the same time" },
  max_playback_rate: { type: "number", def: 2, min: 1, max: 2, label: "Fastest playback speed" },
  max_video_height: { type: "enum", def: 1080, values: [360, 720, 1080], label: "Best video quality" },
  transition: { type: "enum", def: "move", values: ["move", "keep"], label: "Content updates" },
  certificate_signatory: { type: "string", def: "", max: 120, label: "Signatory name" },
  certificate_signatory_title: { type: "string", def: "", max: 120, label: "Signatory title" },
};

let cache = null;
let cachedAt = 0;

function coerce(key, raw) {
  const d = DEFS[key];
  if (d.type === "bool") return raw === true || raw === "true" || raw === 1;
  if (d.type === "string") return String(raw ?? "").trim().slice(0, d.max);
  if (d.type === "enum") {
    const hit = d.values.find((v) => String(v) === String(raw));
    return hit === undefined ? null : hit;
  }
  const n = Number(raw);
  if (raw === "" || raw === null || !Number.isFinite(n) || n < d.min || n > d.max || (d.type === "int" && !Number.isInteger(n))) return null;
  return n;
}

async function load() {
  if (cache && Date.now() - cachedAt < 5000) return cache;
  const stored = Object.fromEntries((await settings.all("university.")).map((r) => [r.key.slice("university.".length), r.value]));
  const out = {};
  for (const [k, d] of Object.entries(DEFS)) {
    const v = stored[k] === undefined ? null : coerce(k, stored[k]);
    out[k] = v === null ? d.def : v;
  }
  cache = out;
  cachedAt = Date.now();
  return out;
}

/** Validates and saves the given keys. Returns { before, after }. */
async function save(patch, userId) {
  const before = { ...(await load()) };
  const errors = {};
  const clean = {};
  for (const [k, raw] of Object.entries(patch || {})) {
    const d = DEFS[k];
    if (!d) continue;
    const v = coerce(k, raw);
    if (v === null) errors[k] = d.type === "enum" ? "Choose one of the listed options." : `${d.label} must be ${d.type === "int" ? "a whole number " : ""}between ${d.min} and ${d.max}.`;
    else clean[k] = v;
  }
  if (Object.keys(errors).length) throw validation(errors);
  for (const [k, v] of Object.entries(clean)) await settings.set(`university.${k}`, v, userId);
  cache = null;
  return { before, after: await load() };
}

const reset = () => {
  cache = null;
};

module.exports = { load, save, reset, DEFS };
