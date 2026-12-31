// certificates.js — completion certificates: issued automatically, verified
// publicly by number, revoked or reissued only by an authorised admin with a
// recorded reason. Certificates are never edited or deleted.
const crypto = require("crypto");
const PDFDocument = require("pdfkit");
const QRCode = require("qrcode");
const { query, one, tx, json } = require("../../../core/db.js");
const bus = require("../../../core/events.js");
const { conflict, notFound } = require("../../../core/errors.js");
const { paging } = require("../../../core/paging.js");
const { str, idOf, log, invalid } = require("../content/common.js");
const options = require("../options.js");
const events = require("./events.js");

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O/1/I
const code = (n) => Array.from(crypto.randomBytes(n), (b) => ALPHABET[b % 32]).join("");
const site = () => (process.env.PUBLIC_SITE_URL || process.env.CORS_ORIGIN || "http://localhost:5173").split(",")[0].replace(/\/$/, "");
const verifyUrl = (no) => `${site()}/university/verify/${encodeURIComponent(no)}`;

/**
 * Create the certificates of a completed enrolment (once; safe to call again).
 * A course can name several certificates: the learner receives all of them. A
 * course without names gives one certificate with the course name. `award`
 * limits it to one of them (used when a certificate is reissued).
 */
async function issue(conn, enrollmentId, { by = null, replaces = null, award } = {}) {
  const e = await one(
    `SELECT e.*, s.name, v.snapshot_json FROM uni_enrollments e JOIN uni_students s ON s.id = e.student_id JOIN uni_versions v ON v.id = e.course_version_id WHERE e.id = :id FOR UPDATE`,
    { id: enrollmentId }, conn
  );
  if (!e || e.status !== "completed") throw conflict("A certificate is issued only after the course is completed.");
  const snap = json(e.snapshot_json);
  const named = (snap.certificates || []).map((c) => c.title);
  const awards = award !== undefined ? [award] : named.length ? named : [null];
  const out = [];
  for (const title of awards) {
    const existing = await one("SELECT id, certificate_no FROM uni_certificates WHERE enrollment_id = :id AND status = 'valid' AND award_title <=> :a", { id: e.id, a: title }, conn);
    out.push(existing ? { id: String(existing.id), certificateNo: existing.certificate_no, created: false } : await insert(conn, e, { course: snap.title, award: title, by, replaces }));
  }
  const fresh = out.filter((c) => c.created).map((c) => c.id);
  if (fresh.length) await bus.emit("university.certificate_issued", { certificateIds: fresh }, conn, { key: fresh[0] });
  return out;
}
async function insert(conn, e, { course, award, by, replaces }) {
  for (let i = 0; ; i++) {
    const no = `IXU-${new Date().getUTCFullYear()}-${code(4)}-${code(4)}`;
    try {
      const r = await query(
        `INSERT INTO uni_certificates (certificate_no, enrollment_id, student_id, course_id, course_version_id, holder_name, course_title, award_title, completed_at, issued_by, replaces_id)
         VALUES (:n, :e, :s, :c, :v, :h, :t, :aw, :d, :u, :r)`,
        { n: no, e: e.id, s: e.student_id, c: e.course_id, v: e.course_version_id, h: e.name, t: course, aw: award, d: e.completed_at, u: by, r: replaces }, conn
      );
      await events.add(conn, { studentId: e.student_id, enrollmentId: e.id, courseId: e.course_id, type: replaces ? "certificate_reissued" : "certificate_issued", data: { certificateNo: no, ...(award ? { certificate: award } : {}) }, actorId: by });
      return { id: String(r.insertId), certificateNo: no, created: true };
    } catch (err) {
      if (err.code !== "ER_DUP_ENTRY" || i > 4) throw err;
    }
  }
}
/** Valid certificates by enrolment: Map(enrolment id → [{ certificateNo, title }]). */
async function earned(enrollmentIds, conn = null) {
  const map = new Map(enrollmentIds.map((id) => [String(id), []]));
  for (const id of map.keys()) for (const c of await query("SELECT certificate_no, COALESCE(award_title, course_title) AS title FROM uni_certificates WHERE enrollment_id = :e AND status = 'valid' ORDER BY id", { e: id }, conn)) map.get(id).push({ certificateNo: c.certificate_no, title: c.title });
  return map;
}

const J = (c) => ({
  id: String(c.id), certificateNo: c.certificate_no, holder: c.holder_name, course: c.course_title, award: c.award_title || null, courseId: String(c.course_id), studentId: String(c.student_id), enrollmentId: String(c.enrollment_id), status: c.status, issuedAt: c.issued_at, completedAt: c.completed_at,
  reason: c.status_reason, changedAt: c.status_changed_at, changedBy: c.changed_by || null, email: c.email, mobile: c.mobile, replaces: c.replaces_no || null, replacedBy: c.replaced_by_no || null, verifyUrl: verifyUrl(c.certificate_no),
});
const SELECT = `SELECT c.*, s.email, s.mobile, u.email AS changed_by, o.certificate_no AS replaces_no, n.certificate_no AS replaced_by_no
  FROM uni_certificates c JOIN uni_students s ON s.id = c.student_id LEFT JOIN users u ON u.id = c.status_changed_by LEFT JOIN uni_certificates o ON o.id = c.replaces_id LEFT JOIN uni_certificates n ON n.replaces_id = c.id`;

async function list(req) {
  const pg = paging(req, { def: 25, max: 100 });
  const where = ["1 = 1"];
  const p = {};
  const q = str(req.query.q, 100);
  if (q) (where.push("(c.certificate_no LIKE :q OR c.holder_name LIKE :q OR s.email LIKE :q OR s.mobile LIKE :q)"), (p.q = `%${q}%`));
  if (["valid", "revoked", "replaced"].includes(req.query.status)) (where.push("c.status = :st"), (p.st = req.query.status));
  if (idOf(req.query.course)) (where.push("c.course_id = :c"), (p.c = idOf(req.query.course)));
  const w = where.join(" AND ");
  const rows = await query(`${SELECT} WHERE ${w} ORDER BY c.id DESC ${pg.sql}`, p);
  const total = await one(`SELECT COUNT(*) AS n FROM uni_certificates c JOIN uni_students s ON s.id = c.student_id WHERE ${w}`, p);
  return { total: Number(total.n), page: pg.page, limit: pg.limit, certificates: rows.map(J) };
}
async function byNo(no) {
  const c = await one(`${SELECT} WHERE c.certificate_no = :n`, { n: String(no || "").trim().toUpperCase().slice(0, 40) });
  if (!c) throw notFound("No certificate has this number.");
  return J(c);
}
async function byId(id) {
  const c = idOf(id) && (await one(`${SELECT} WHERE c.id = :id`, { id: idOf(id) }));
  if (!c) throw notFound("Certificate not found.");
  return J(c);
}

/** What anyone may see when they check a certificate: no contact details. */
async function verify(no) {
  const c = await byNo(no);
  return { certificateNo: c.certificateNo, holder: c.holder, course: c.course, award: c.award, issuedAt: c.issuedAt, completedAt: c.completedAt, status: c.status, statusChangedAt: c.changedAt, replacedBy: c.replacedBy };
}

function needReason(reason) {
  const r = str(reason, 500);
  if (r.length < 3) throw invalid("reason", "Enter a reason. It is kept with the certificate.");
  return r;
}
async function revoke(id, reason, ctx) {
  const why = needReason(reason);
  return tx(async (conn) => {
    const c = await one("SELECT * FROM uni_certificates WHERE id = :id FOR UPDATE", { id: idOf(id) }, conn);
    if (!c) throw notFound("Certificate not found.");
    if (c.status !== "valid") throw conflict("This certificate is not valid any more, so it cannot be revoked.");
    await query("UPDATE uni_certificates SET status = 'revoked', status_reason = :r, status_changed_at = CURRENT_TIMESTAMP(3), status_changed_by = :u WHERE id = :id", { r: why, u: ctx.user.id, id: c.id }, conn);
    await events.add(conn, { studentId: c.student_id, enrollmentId: c.enrollment_id, courseId: c.course_id, type: "certificate_revoked", data: { certificateNo: c.certificate_no, reason: why }, actorId: ctx.user.id });
    await log(ctx, "certificate.revoked", "certificate", c.id, { before: { status: "valid" }, after: { status: "revoked", certificateNo: c.certificate_no }, reason: why }, conn);
  });
}
/** New number with the learner's current name. A valid old one becomes "replaced"; a revoked one stays revoked. */
async function reissue(id, reason, ctx) {
  const why = needReason(reason);
  return tx(async (conn) => {
    const c = await one("SELECT * FROM uni_certificates WHERE id = :id FOR UPDATE", { id: idOf(id) }, conn);
    if (!c) throw notFound("Certificate not found.");
    if (c.status === "replaced") throw conflict("This certificate was already replaced by a newer one.");
    if (await one("SELECT id FROM uni_certificates WHERE replaces_id = :id", { id: c.id }, conn)) throw conflict("This certificate was already reissued.");
    if (c.status === "valid") await query("UPDATE uni_certificates SET status = 'replaced', status_reason = :r, status_changed_at = CURRENT_TIMESTAMP(3), status_changed_by = :u WHERE id = :id", { r: why, u: ctx.user.id, id: c.id }, conn);
    const [n] = await issue(conn, c.enrollment_id, { by: ctx.user.id, replaces: c.id, award: c.award_title || null });
    await log(ctx, "certificate.reissued", "certificate", n.id, { before: { certificateNo: c.certificate_no, status: c.status }, after: { certificateNo: n.certificateNo }, reason: why }, conn);
    return n;
  });
}

const qrSvg = (no) => QRCode.toString(verifyUrl(no), { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#0b1f3a", light: "#ffffff" } });

/** A4 landscape certificate with the number and a QR code to the public check page. */
async function pdf(cert) {
  const o = await options.load();
  const qr = QRCode.create(verifyUrl(cert.certificateNo), { errorCorrectionLevel: "M" }).modules;
  const safe = (s) => String(s ?? "").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
  const day = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, info: { Title: `Certificate ${cert.certificateNo}`, Author: "Ixitek University", Producer: "IXITEK", Creator: "IXITEK" } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks))).on("error", reject);
    const W = doc.page.width;
    const H = doc.page.height;
    const NAVY = "#0b1f3a";
    const BLUE = "#0b4f9c";
    const GREY = "#56657a";
    doc.rect(0, 0, W, H).fill("#ffffff");
    doc.rect(0, 0, 14, H).fill(BLUE);
    doc.lineWidth(0.8).strokeColor("#c9d5e6").rect(38, 28, W - 66, H - 56).stroke();
    const L = 76;
    const text = (t, x, y, opt = {}) => doc.text(safe(t), x, y, { lineBreak: false, ...opt });
    doc.fillColor(BLUE).font("Helvetica-Bold").fontSize(24);
    text("IXITEK", L, 62);
    doc.fillColor(NAVY).font("Helvetica").fontSize(24);
    text("University", L + 92, 62);
    doc.fillColor(GREY).fontSize(12);
    text("Certificate of completion", L, 152);
    let size = 38;
    doc.font("Helvetica-Bold").fontSize(size);
    while (doc.widthOfString(safe(cert.holder)) > W - L - 80 && size > 18) doc.fontSize(--size);
    doc.fillColor(NAVY);
    text(cert.holder, L, 176);
    doc.fillColor(GREY).font("Helvetica").fontSize(12);
    text(cert.award ? "has completed every lesson, passed every assessment and earned the title" : "has completed every lesson and passed every assessment of the course", L, 236);
    doc.fillColor(BLUE).font("Helvetica-Bold").fontSize(cert.award ? 26 : 22).text(safe(cert.award || cert.course), L, 260, { width: W - L - 220, height: cert.award ? 62 : 84, ellipsis: true });
    if (cert.award) {
      doc.fillColor(GREY).font("Helvetica").fontSize(12).text(`Course: ${safe(cert.course)}`, L, Math.min(doc.y + 8, 330), { width: W - L - 220, height: 30, ellipsis: true });
    }
    const y = H - 168;
    const col = (label, value, x) => {
      doc.fillColor(GREY).font("Helvetica").fontSize(9);
      text(label, x, y);
      doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(12);
      text(value, x, y + 14);
    };
    col("Completed on", day(cert.completedAt), L);
    col("Issued on", day(cert.issuedAt), L + 170);
    col("Certificate number", cert.certificateNo, L + 340);
    if (o.certificate_signatory) {
      doc.strokeColor("#9fb0c7").lineWidth(0.8).moveTo(L, H - 84).lineTo(L + 200, H - 84).stroke();
      doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(10);
      text(o.certificate_signatory, L, H - 78);
      doc.fillColor(GREY).font("Helvetica").fontSize(9);
      text(o.certificate_signatory_title, L, H - 64);
    }
    const S = 92;
    const cell = S / qr.size;
    const qx = W - 60 - S;
    const qy = H - 176;
    doc.fillColor(NAVY);
    for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.get(r, c)) doc.rect(qx + c * cell, qy + r * cell, cell + 0.15, cell + 0.15);
    doc.fill();
    doc.fillColor(GREY).font("Helvetica").fontSize(7.5).text("Scan to check this certificate", qx - 20, qy + S + 8, { width: S + 40, align: "center" });
    doc.fillColor(GREY).fontSize(8);
    text(verifyUrl(cert.certificateNo).replace(/^https?:\/\//, ""), L + 340, y + 34);
    if (cert.status !== "valid") {
      doc.save().rotate(-18, { origin: [W / 2, H / 2] }).fillColor("#c81e1e").opacity(0.2).font("Helvetica-Bold").fontSize(110).text(cert.status === "revoked" ? "REVOKED" : "REPLACED", 0, H / 2 - 60, { width: W, align: "center" }).restore();
    }
    doc.end();
  });
}

module.exports = { issue, earned, list, byId, byNo, verify, revoke, reissue, pdf, qrSvg, verifyUrl, J, SELECT };
