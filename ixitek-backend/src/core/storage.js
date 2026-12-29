// storage.js — file storage behind a tiny adapter interface so business
// code never touches the filesystem directly. `local` writes under
// STORAGE_DIR (keep it OUTSIDE the deployed app folder in production).
// An S3-compatible / Cloudinary adapter can implement the same methods.
// Large private media (University videos) also uses the second group below:
// positional writes for resumable uploads, moves, prefix cleanup and disk
// space checks.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { config } = require("./config.js");

function safeKey(key) {
  const normalized = path.posix.normalize(String(key)).replace(/^\/+/, "");
  if (normalized.startsWith("..") || normalized.includes("\0")) throw new Error("Invalid storage key");
  return normalized;
}

const local = {
  name: "local",
  async put(key, buffer) {
    const k = safeKey(key);
    const full = path.join(config.storage.localDir, k);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    await fs.promises.writeFile(full, buffer, { flag: "wx" });
    return { key: k, bytes: buffer.length };
  },
  async get(key) {
    return fs.promises.readFile(path.join(config.storage.localDir, safeKey(key)));
  },
  stream(key) {
    return fs.createReadStream(path.join(config.storage.localDir, safeKey(key)));
  },
  async exists(key) {
    try {
      await fs.promises.access(path.join(config.storage.localDir, safeKey(key)));
      return true;
    } catch {
      return false;
    }
  },

  // ── Large files ──
  /** Absolute path of a stored file, for tools that need one (ffmpeg). */
  pathFor(key) {
    return path.join(config.storage.localDir, safeKey(key));
  },
  async size(key) {
    const st = await fs.promises.stat(this.pathFor(key)).catch(() => null);
    return st && st.isFile() ? st.size : null;
  },
  /** Write part of a file at a byte offset (chunks may arrive in any order). */
  async writeAt(key, buffer, offset) {
    const full = this.pathFor(key);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    const fh = await fs.promises.open(full, fs.constants.O_CREAT | fs.constants.O_WRONLY, 0o640);
    try {
      let done = 0;
      while (done < buffer.length) done += (await fh.write(buffer, done, buffer.length - done, offset + done)).bytesWritten;
    } finally {
      await fh.close();
    }
  },
  async move(from, to) {
    const dest = this.pathFor(to);
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.rename(this.pathFor(from), dest);
  },
  async remove(key) {
    await fs.promises.rm(this.pathFor(key), { force: true });
  },
  /** Remove a whole folder. The prefix must be at least two levels deep, so a bad value can never empty the storage root. */
  async removePrefix(prefix) {
    const k = safeKey(prefix).replace(/\/+$/, "");
    if (k.split("/").filter(Boolean).length < 2) throw new Error("Refusing to remove a top-level storage folder");
    await fs.promises.rm(this.pathFor(k), { recursive: true, force: true });
  },
  /** Names directly under a prefix: [{ name, dir, mtimeMs }]. */
  async list(prefix) {
    const full = this.pathFor(prefix);
    const entries = await fs.promises.readdir(full, { withFileTypes: true }).catch(() => []);
    return Promise.all(entries.map(async (e) => ({ name: e.name, dir: e.isDirectory(), mtimeMs: (await fs.promises.stat(path.join(full, e.name)).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs })));
  },
  /** Free bytes on the storage disk, or null when the platform cannot tell. */
  async freeBytes() {
    try {
      await fs.promises.mkdir(config.storage.localDir, { recursive: true });
      const s = await fs.promises.statfs(config.storage.localDir);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      return null;
    }
  },
};

const drivers = { local };

function driver() {
  const d = drivers[config.storage.driver];
  if (!d) throw new Error(`Unknown STORAGE_DRIVER "${config.storage.driver}"`);
  return d;
}

function newKey(prefix, originalName = "") {
  const ext = path.extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 10);
  const d = new Date();
  return `${prefix}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${crypto.randomUUID()}${ext}`;
}

module.exports = { driver, newKey };
