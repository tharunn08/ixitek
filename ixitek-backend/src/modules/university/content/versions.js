// versions.js — immutable published snapshots (uni_versions). A row is only
// ever inserted: publishing writes the next version, restoring an old version
// writes a new one that points back to it.
const crypto = require("crypto");
const { query, queryText, one, json } = require("../../../core/db.js");
const { notFound } = require("../../../core/errors.js");

/** JSON with sorted keys, so equal content always has the same checksum. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
const checksum = (snapshot) => crypto.createHash("sha256").update(stable(snapshot)).digest("hex");

// Snapshots never change, so they can be cached for the life of the process.
const cache = new Map();
function remember(row) {
  const v = { id: String(row.id), type: row.entity_type, entityId: String(row.entity_id), no: row.version_no, snapshot: json(row.snapshot_json), checksum: row.checksum, createdAt: row.created_at, createdBy: row.created_by_email, note: row.change_note, restoredFromId: row.restored_from_id ? String(row.restored_from_id) : null };
  return v;
}
const COLS = "id, entity_type, entity_id, version_no, snapshot_json, checksum, change_note, restored_from_id, created_by_email, created_at";

async function getMany(ids, conn = null) {
  const want = [...new Set(ids.filter(Boolean).map(String))];
  const out = new Map();
  const missing = [];
  for (const id of want) (cache.has(id) ? out.set(id, cache.get(id)) : missing.push(id));
  if (missing.length) {
    for (const row of await queryText(`SELECT ${COLS} FROM uni_versions WHERE id IN (?)`, [missing], conn)) {
      const v = remember(row);
      out.set(v.id, v);
      if (!conn) {
        if (cache.size > 2000) cache.delete(cache.keys().next().value);
        cache.set(v.id, v);
      }
    }
  }
  return out;
}

async function get(id, conn = null) {
  const v = (await getMany([id], conn)).get(String(id));
  if (!v) throw notFound("That version was not found.");
  return v;
}

/** Insert the next version. The caller holds a row lock on the entity. */
async function create({ type, id, snapshot, note = null, restoredFromId = null, user = null }, conn) {
  const last = await one("SELECT COALESCE(MAX(version_no), 0) AS n FROM uni_versions WHERE entity_type = :t AND entity_id = :id", { t: type, id }, conn);
  const no = Number(last.n) + 1;
  const r = await query(
    `INSERT INTO uni_versions (entity_type, entity_id, version_no, snapshot_json, checksum, change_note, restored_from_id, created_by, created_by_email)
     VALUES (:t, :id, :no, :s, :c, :note, :rf, :u, :ue)`,
    { t: type, id, no, s: JSON.stringify(snapshot), c: checksum(snapshot), note: note ? String(note).slice(0, 500) : null, rf: restoredFromId, u: user ? user.id : null, ue: user ? user.email : "system" },
    conn
  );
  return { id: String(r.insertId), no };
}

async function history(type, id) {
  const rows = await query(
    `SELECT v.id, v.version_no, v.change_note, v.created_by_email, v.created_at, u.name AS created_by_name, f.version_no AS restored_from_no
       FROM uni_versions v LEFT JOIN users u ON u.id = v.created_by LEFT JOIN uni_versions f ON f.id = v.restored_from_id
      WHERE v.entity_type = :t AND v.entity_id = :id ORDER BY v.version_no DESC`,
    { t: type, id }
  );
  return rows.map((r) => ({ id: String(r.id), version: r.version_no, note: r.change_note, by: r.created_by_name || r.created_by_email, byEmail: r.created_by_email, at: r.created_at, restoredFrom: r.restored_from_no || null }));
}

module.exports = { create, get, getMany, history, checksum, stable };
