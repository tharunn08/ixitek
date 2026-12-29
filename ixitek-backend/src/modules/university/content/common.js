// common.js — small helpers shared by the University content services.
const { query, one } = require("../../../core/db.js");
const audit = require("../../../core/audit.js");
const { validation, notFound } = require("../../../core/errors.js");

const str = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").trim().slice(0, max);
const idOf = (v) => (/^\d{1,18}$/.test(String(v ?? "")) ? String(v) : null);
const list = (v, { max = 30, len = 300 } = {}) => (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((x) => str(x, len)).filter(Boolean).slice(0, max);

function invalid(field, message) {
  return validation({ [field]: message }, message);
}

/** Optional whole number in a range: "" / null → null. */
function intOrNull(v, field, label, min, max) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw invalid(field, `${label} must be a whole number between ${min} and ${max}.`);
  return n;
}
function dateOrNull(v, field) {
  if (v === null || v === undefined || v === "") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw invalid(field, "Choose a valid date and time.");
  return d;
}

const TABLE = { course: "uni_courses", module: "uni_modules", lesson: "uni_lessons", video: "uni_videos", exam: "uni_exams" };
const NAME = { course: "Course", module: "Module", lesson: "Lesson", video: "Video", exam: "Exam" };
async function row(type, id, conn = null, { lock = false } = {}) {
  const key = idOf(id);
  const r = key && (await one(`SELECT * FROM ${TABLE[type]} WHERE id = :id${type === "video" ? " AND deleted_at IS NULL" : ""}${lock ? " FOR UPDATE" : ""}`, { id: key }, conn));
  if (!r) throw notFound(`${NAME[type]} not found.`);
  return r;
}

const log = (ctx, action, type, id, extra = {}, conn = null) =>
  audit.record({ ...(ctx.req ? { req: ctx.req } : { actorId: ctx.user ? ctx.user.id : null, actorEmail: ctx.user ? ctx.user.email : "system" }), action: `university.${action}`, entityType: `university_${type}`, entityId: id, ...extra }, conn);

/** Next free sort position inside a parent. */
async function nextOrder(table, where, params, conn = null) {
  const r = await one(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`, params, conn);
  return Number(r.n);
}

async function applyOrder(table, ids, conn) {
  for (let i = 0; i < ids.length; i++) await query(`UPDATE ${table} SET sort_order = :n WHERE id = :id`, { n: i + 1, id: ids[i] }, conn);
}

module.exports = { str, idOf, list, invalid, intOrNull, dateOrNull, row, log, nextOrder, applyOrder };
