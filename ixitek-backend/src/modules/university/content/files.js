// files.js — images (course artwork, thumbnails) and downloadable lesson
// resources. Everything is checked by content, not only by name, and stored
// privately; it is served through authorised routes only.
const path = require("path");
const crypto = require("crypto");
const { query, one } = require("../../../core/db.js");
const storage = require("../../../core/storage.js");
const { str, invalid } = require("./common.js");

let sharp = null;
try {
  sharp = require("sharp");
} catch {
  sharp = null;
}

function imageType(b) {
  if (b.length > 12 && b.readUInt32BE(0) === 0x89504e47) return { ext: ".png", mime: "image/png" };
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: ".jpg", mime: "image/jpeg" };
  if (b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return { ext: ".webp", mime: "image/webp" };
  return null;
}

/** Validates an uploaded image and shrinks it to a sensible web size. */
async function readImage(file, { width = 1920 } = {}) {
  if (!file || !file.buffer || !file.buffer.length) throw invalid("image", "Choose an image.");
  const t = imageType(file.buffer);
  if (!t) throw invalid("image", "Use a JPG, PNG or WebP image.");
  if (!sharp) return { ...t, buffer: file.buffer };
  try {
    const buffer = await sharp(file.buffer, { limitInputPixels: 50e6 }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 84 }).toBuffer();
    return { ext: ".webp", mime: "image/webp", buffer };
  } catch {
    throw invalid("image", "This image is damaged or too large to read.");
  }
}

const RESOURCE = {
  ".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", ".zip": "application/zip", ".csv": "text/csv", ".txt": "text/plain", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
};
function readResource(file) {
  if (!file || !file.buffer || !file.buffer.length) throw invalid("file", "Choose a file.");
  // Multer gives the original name as latin1 bytes.
  const name = path.basename(str(Buffer.from(file.originalname || "", "latin1").toString("utf8"), 200).replace(/\\/g, "/"));
  const ext = path.extname(name).toLowerCase();
  const mime = RESOURCE[ext];
  if (!mime) throw invalid("file", `This file type is not supported. Use ${Object.keys(RESOURCE).map((e) => e.slice(1).toUpperCase()).join(", ")}.`);
  const b = file.buffer;
  const zip = b.readUInt32BE(0) === 0x504b0304;
  const ok = ext === ".pdf" ? b.toString("latin1", 0, 1024).includes("%PDF-") : [".docx", ".xlsx", ".pptx", ".zip"].includes(ext) ? zip : mime.startsWith("image/") ? Boolean(imageType(b)) : !b.subarray(0, 4096).includes(0);
  if (!ok) throw invalid("file", `This file is not a valid ${ext.slice(1).toUpperCase()} file.`);
  return { name, ext, mime, buffer: b };
}

async function save({ buffer, ext, mime, name = "" }, purpose, userId, conn = null) {
  const key = storage.newKey(`university/${purpose === "university_image" ? "images" : "resources"}`, name || `x${ext}`);
  await storage.driver().put(key, buffer);
  const r = await query("INSERT INTO files (storage_key, driver, original_name, mime, bytes, sha256, purpose, created_by) VALUES (:k, :d, :n, :m, :b, :s, :p, :u)", { k: key, d: storage.driver().name, n: name, m: mime, b: buffer.length, s: crypto.createHash("sha256").update(buffer).digest("hex"), p: purpose, u: userId }, conn);
  return String(r.insertId);
}
const find = (id) => one("SELECT * FROM files WHERE id = :id AND deleted_at IS NULL", { id });

/** Send a stored file. `download` forces "save as" with its original name. */
function send(res, next, f, { download = false, cache = "private, no-store" } = {}) {
  res.set({ "Content-Type": f.mime, "Content-Length": String(f.bytes), "Cache-Control": cache, "X-Content-Type-Options": "nosniff" });
  if (download) res.set("Content-Disposition", `attachment; filename="${f.original_name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(f.original_name)}`);
  storage.driver().stream(f.storage_key).on("error", next).pipe(res);
}

module.exports = { readImage, readResource, save, find, send, imageType };
