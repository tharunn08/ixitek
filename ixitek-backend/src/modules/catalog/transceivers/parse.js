// transceivers/parse.js — turns the manager's transceiver CSV into product
// records. Pure functions, no database.
//
// Rules:
//  • Supplied wording is kept exactly; nothing is guessed or filled in.
//  • Anything marked TBC becomes a pending confirmation (staff only) and is
//    left out of the product's technical attributes.
//  • Rows are identified by "<Range>|<Sub-range>", so re-importing an updated
//    file updates the same products instead of creating duplicates.
const crypto = require("crypto");
const { parse } = require("csv-parse/sync");

const COLUMNS = {
  range: "Range",
  subRange: "Sub-range",
  name: "Product name",
  partNumber: "Part number",
  formFactor: "Form factor",
  dataRate: "Data rate",
  reachType: "Reach type",
  fiberMode: "Fiber mode",
  wavelength: "Wavelength",
  connector: "Connector",
  reach: "Typical reach / length",
  compatibility: "Compatibility / coding",
  price: "Price (INR / unit)",
  availability: "Availability",
  status: "Status",
};
const REQUIRED = ["range", "subRange", "name", "formFactor", "dataRate", "reachType"];
const MAX_ROWS = 2000;

/** Exact customer wording for NVIDIA-platform products (set by the business; do not edit). */
const NVIDIA_WARNING = "NVIDIA-platform compatible, subject to qualification.";

/** Prefix of the internal placeholder stored in products.sku until a real part number is assigned. Never shown as a part number. */
const PLACEHOLDER_PREFIX = "TBC-";
const SKU_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/+#() ]{0,99}$/;

const SUPPLY_NOTE = /confirm (supply|availability)/i;
const isTbc = (v) => /\bTBC\b/i.test(String(v || ""));
const isBlank = (v) => ["", "-", "–", "—", "n/a"].includes(String(v || "").trim().toLowerCase());
const isSignedOff = (status) => /^(confirmed|approved|ready|publish)/i.test(String(status || "").trim());

function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\+/g, "-plus")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 150);
}

/** Leading form-factor token of the product name, e.g. "QSFP-DD" ("<Form factor> <Rate> <Reach> …" naming pattern). */
const nameToken = (name) => String(name || "").trim().split(/\s+/)[0] || "";

/** Short group used by the storefront filter, or null to filter on the exact value. */
function filterValue(code, value, productName) {
  const v = String(value || "");
  if (code === "form_factor") return nameToken(productName) || null;
  if (code === "data_rate") {
    const m = /^(\d+(?:\.\d+)?)\s*([GT])/i.exec(v);
    return m ? `${m[1]}${m[2].toUpperCase()}` : null;
  }
  if (code === "fiber_mode") {
    const multi = /multi-?mode/i.test(v);
    const single = /single-?mode/i.test(v);
    if (/copper/i.test(v)) return "Copper";
    if (multi && !single) return "Multimode";
    if (single && !multi) return "Singlemode";
  }
  return null;
}

/** Data rate in Gb/s, so filters sort 10G → 1.6T. */
function filterNumber(code, value) {
  if (code !== "data_rate") return null;
  const m = /^(\d+(?:\.\d+)?)\s*([GT])/i.exec(String(value || ""));
  return m ? Number(m[1]) * (m[2].toUpperCase() === "T" ? 1000 : 1) : null;
}

/** Split the supplied compatibility cell without rewording it. */
function parseCompatibility(text) {
  const note = String(text || "").trim();
  const [head, ...rest] = note.split("|").map((s) => s.trim());
  const out = { platform: "other", note, hosts: null, reference: null, hostNote: null, supplyNote: null };
  const m = /^NVIDIA-platform variant:\s*(.+?)\s+-\s+confirm\b/i.exec(head);
  if (/^NVIDIA-platform/i.test(head)) {
    out.platform = "nvidia";
    out.hosts = m ? m[1] : null;
  } else if (/^Ethernet platforms/i.test(head)) out.platform = "ethernet";
  else if (/^Multi-vendor/i.test(head)) out.platform = "multi_vendor";
  const extra = [];
  for (const part of rest.filter(Boolean)) {
    const ref = /^Ref:\s*(.+)$/i.exec(part);
    if (ref) out.reference = ref[1];
    else if (SUPPLY_NOTE.test(part)) out.supplyNote = part; // for our team, not for customers
    else extra.push(part);
  }
  out.hostNote = extra.join("; ") || null;
  return out;
}

/** The compatibility text without notes meant for our own team ("Proposed variant - confirm supply"). */
const customerNote = (note) => String(note || "").split("|").map((s) => s.trim()).filter((s) => !SUPPLY_NOTE.test(s)).join(" | ");

function heatsinkOf(formFactor, name) {
  if (/\bIHS to RHS\b/.test(name)) return "IHS to RHS";
  const src = /\b(IHS|RHS)\b/.exec(formFactor) || /\b(IHS|RHS)\b/.exec(name);
  if (!src) return null;
  return src[1] === "IHS" ? "IHS (finned heatsink)" : "RHS (flat-top heatsink)";
}

const isCable = (reachType) => /\b(AOC|DAC|ACC)\b/i.test(reachType);

/** One CSV row → product record. */
function parseRow(raw, rowNumber) {
  const errors = [];
  const warnings = [];
  for (const k of REQUIRED) if (isBlank(raw[k])) errors.push(`Missing ${COLUMNS[k]}`);

  const attributes = [];
  const confirmations = [];
  const attr = (code, value) => attributes.push({ code, value, filter: filterValue(code, value, raw.name), number: filterNumber(code, value) });
  const pending = (code, label, sourceValue, blocks = true) => confirmations.push({ code, label, sourceValue: String(sourceValue || "").trim(), blocks });

  // Part number: only a real, supplied value is ever stored as one.
  let partNumber = null;
  if (isBlank(raw.partNumber) || isTbc(raw.partNumber)) pending("part_number", "Ixitek part number", raw.partNumber);
  else if (!SKU_RE.test(raw.partNumber)) errors.push("Part number contains unsupported characters or is longer than 100 characters");
  else partNumber = raw.partNumber;

  const technical = (code, label, value) => {
    if (isBlank(value)) return;
    if (isTbc(value)) pending(code, label, value);
    else attr(code, value);
  };
  technical("form_factor", "Form factor", raw.formFactor);
  technical("data_rate", "Data rate", raw.dataRate);
  technical("reach_type", "Reach type", raw.reachType);
  technical("fiber_mode", "Fiber mode", raw.fiberMode);
  technical("wavelength", "Wavelength", raw.wavelength);

  // "MPO-16/APC TBC": the MPO-16 part is confirmed when the product name states it; only the polish is open.
  const polish = /^(.+?)\/APC TBC$/i.exec(raw.connector || "");
  if (polish && String(raw.name).includes(polish[1])) {
    attr("connector", polish[1]);
    pending("connector", "Connector polish", raw.connector);
  } else technical("connector", "Connector", raw.connector);

  if (isCable(raw.reachType)) technical("length_label", "Cable length", raw.reach);
  else technical("reach_distance", "Reach distance", raw.reach);

  const heatsink = heatsinkOf(raw.formFactor, raw.name);
  if (heatsink) attr("heatsink", heatsink);

  const signedOff = isSignedOff(raw.status);
  const compatibility = parseCompatibility(raw.compatibility);
  if (!signedOff && (isBlank(raw.compatibility) || /\bconfirm\b/i.test(raw.compatibility))) {
    pending("compatibility", compatibility.platform === "nvidia" ? "NVIDIA coding and qualification" : "Host-platform coding", raw.compatibility);
  }
  if (!signedOff && SUPPLY_NOTE.test(`${raw.compatibility} ${raw.reach}`)) {
    pending("supply", "Supply of this variant", compatibility.supplyNote || raw.reach);
  }
  // Price and availability may stay open: the storefront then shows "Request Pricing" and "Lead time on request".
  if (isBlank(raw.price) || isTbc(raw.price)) pending("price", "Price (INR / unit)", raw.price, false);
  else warnings.push("Price supplied: enter it in the product's Pricing panel (prices are stored in USD and converted for display)");
  if (isBlank(raw.availability) || isTbc(raw.availability)) pending("availability", "Availability", raw.availability, false);
  else warnings.push("Availability supplied: record the quantity under Inventory → Stock levels");
  if (!signedOff) pending("sign_off", "Manager sign-off (supply and datasheet values)", raw.status);

  if (String(raw.name).length > 255) errors.push("Product name is longer than 255 characters");
  for (const a of attributes) if (a.value.length > 255) errors.push(`${a.code} is longer than 255 characters`);

  // Range + sub-range identify the row; the form factor makes the public URL readable.
  const slug = slugify(`${nameToken(raw.name)}-${raw.subRange}`);
  return {
    rowNumber,
    raw,
    sourceKey: `${raw.range}|${raw.subRange}`,
    hash: crypto.createHash("sha256").update(JSON.stringify(Object.keys(COLUMNS).map((k) => raw[k]))).digest("hex"),
    range: raw.range,
    subRange: raw.subRange,
    name: raw.name,
    slug,
    partNumber,
    placeholderSku: `${PLACEHOLDER_PREFIX}${slug.toUpperCase()}`.slice(0, 100),
    compatibility,
    attributes,
    confirmations: confirmations.map((c, i) => ({ ...c, sort: i })),
    searchKeywords: keywordsFor(raw, compatibility),
    errors,
    warnings,
  };
}

/** Extra search terms: spellings without punctuation, the host platforms and the platform reference. */
function keywordsFor(raw, compatibility) {
  const token = nameToken(raw.name);
  const list = [raw.subRange, token.replace(/[^A-Za-z0-9]/g, ""), compatibility.hosts, compatibility.reference, compatibility.hostNote];
  return [...new Set(list.filter(Boolean))].join(" ").slice(0, 2000);
}

/** Parse the whole file. Throws on an unreadable file or missing columns. */
function parseCsv(buffer) {
  const records = parse(buffer, { bom: true, relax_column_count: true, skip_empty_lines: true, trim: true });
  if (!records.length) throw new Error("The file is empty.");
  const norm = (s) => String(s || "").trim().toLowerCase();
  const header = records[0].map(norm);
  const index = {};
  const missing = [];
  for (const [key, label] of Object.entries(COLUMNS)) {
    const i = header.indexOf(norm(label));
    if (i < 0) missing.push(label);
    index[key] = i;
  }
  if (missing.length) throw new Error(`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`);
  if (records.length - 1 > MAX_ROWS) throw new Error(`Maximum ${MAX_ROWS} rows per file.`);

  const rows = records.slice(1).map((rec, i) => {
    const raw = {};
    for (const [key, col] of Object.entries(index)) raw[key] = String(rec[col] ?? "").trim();
    return parseRow(raw, i + 2);
  });
  // Every row must be unique: nothing is silently merged or dropped.
  const seen = { sourceKey: new Map(), slug: new Map(), partNumber: new Map() };
  const label = { sourceKey: "Range and Sub-range", slug: "Product URL", partNumber: "Part number" };
  for (const r of rows) {
    for (const k of Object.keys(seen)) {
      if (!r[k]) continue;
      if (seen[k].has(r[k])) r.errors.push(`${label[k]} already used on row ${seen[k].get(r[k])}`);
      else seen[k].set(r[k], r.rowNumber);
    }
  }
  return rows;
}

module.exports = { COLUMNS, NVIDIA_WARNING, PLACEHOLDER_PREFIX, SKU_RE, parseCsv, parseRow, parseCompatibility, customerNote, filterValue, filterNumber, isTbc, isBlank, slugify };
