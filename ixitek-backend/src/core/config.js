// config.js — every environment variable the backend reads, in one place.
// Nothing secret is hard-coded; production refuses to start with unsafe
// defaults (see assertProductionSafe).
const path = require("path");
const fs = require("fs");

// Load ixitek-backend/.env (never overrides variables the host already set).
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env"), quiet: true });

const env = process.env;
const isProd = env.NODE_ENV === "production";
const isTest = env.NODE_ENV === "test";

function int(v, d) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
}

function bool(v, d = false) {
  if (v === undefined || v === "") return d;
  return ["1", "true", "yes", "on"].includes(String(v).toLowerCase());
}

const backendRoot = path.join(__dirname, "..", "..");

const holdsFiles = (dir) => fs.existsSync(dir) && fs.readdirSync(dir).some((n) => n !== "img-cache"); // the image cache rebuilds itself

/**
 * Folder for uploads and videos.
 *  1. STORAGE_DIR.
 *  2. `ixitek-storage` next to BACKUP_DIR, when BACKUP_DIR is outside the app
 *     and outside a public web folder. Hosts that build every release into a
 *     new folder (Hostinger) would otherwise lose the files.
 *  3. data/storage inside the app: development, or when it already holds files.
 */
function storageDir(e, root, hasFiles = holdsFiles) {
  const inApp = path.join(root, "data", "storage");
  if (e.STORAGE_DIR) return { dir: path.resolve(root, e.STORAGE_DIR), source: "STORAGE_DIR" };
  if (e.NODE_ENV !== "production" || !e.BACKUP_DIR || hasFiles(inApp)) return { dir: inApp, source: "app" };
  const base = path.dirname(path.resolve(root, e.BACKUP_DIR));
  const app = path.dirname(root);
  const insideApp = `${base}${path.sep}`.startsWith(`${app}${path.sep}`);
  const isPublic = base.split(path.sep).some((x) => ["public_html", "public", "www", "htdocs", "dist"].includes(x.toLowerCase()));
  if (insideApp || isPublic || base === path.parse(base).root) return { dir: inApp, source: "app" };
  return { dir: path.join(base, "ixitek-storage"), source: "BACKUP_DIR" };
}
const storage = storageDir(env, backendRoot);

const config = {
  isProd,
  isTest,
  port: int(env.PORT, 5000),
  corsOrigins: (env.CORS_ORIGIN || "http://localhost:5173")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  trustProxy: env.TRUST_PROXY !== undefined
    ? env.TRUST_PROXY
    : isProd
      ? "1"
      : "0",

  db: {
    host: env.DB_HOST || "127.0.0.1",
    port: int(env.DB_PORT, 3306),
    user: env.DB_USER || "",
    password: env.DB_PASSWORD || "",
    database: env.DB_NAME || "",
    connectionLimit: int(env.DB_POOL_SIZE, 10),

    ssl: bool(env.DB_SSL)
      ? {
          rejectUnauthorized: bool(env.DB_SSL_REJECT_UNAUTHORIZED, true),
          ...(env.DB_SSL_CA
            ? { ca: fs.readFileSync(env.DB_SSL_CA, "utf8") }
            : {}),
        }
      : undefined,

    slowQueryMs: int(env.DB_SLOW_QUERY_MS, 500),
  },

  // Legacy SQLite file — only read by the one-time migration script.
  legacySqlitePath: env.LEGACY_SQLITE_PATH
    ? path.resolve(backendRoot, env.LEGACY_SQLITE_PATH)
    : env.DB_PATH
      ? path.resolve(backendRoot, env.DB_PATH)
      : path.join(backendRoot, "data", "ixitek.db"),

  auth: {
    jwtSecret: env.JWT_SECRET || "",
    cookieName: env.AUTH_COOKIE_NAME || "ixitek_session",
    csrfCookieName: "ixitek_csrf",
    cookieSecure: env.COOKIE_SECURE !== undefined
      ? bool(env.COOKIE_SECURE)
      : isProd,
    shortTtl: env.JWT_TTL_SHORT || "8h",
    longTtl: env.JWT_TTL_LONG || "30d",
    maxFailedLogins: int(env.AUTH_MAX_FAILED_LOGINS, 8),
    lockMinutes: int(env.AUTH_LOCK_MINUTES, 15),
  },

  owner: {
    name: env.OWNER_NAME || "Ixitek Admin",
    email: (env.OWNER_EMAIL || "").trim().toLowerCase(),
    password: env.OWNER_PASSWORD || "",
  },

  storage: {
    driver: env.STORAGE_DRIVER || "local",
    localDir: storage.dir,
    source: storage.source,
    persistent: storage.source !== "app" || !isProd,
  },

  backups: {
    dir: env.BACKUP_DIR
      ? path.resolve(backendRoot, env.BACKUP_DIR)
      : path.join(backendRoot, "data", "backups"),
    intervalHours: int(env.BACKUP_INTERVAL_HOURS, 6),
    retention: int(env.BACKUP_RETENTION, 30),

    // Tiered retention (daily / weekly / monthly / interval / other such as manual & pre-migration).
    keep: {
      daily: int(env.BACKUP_KEEP_DAILY, 7),
      weekly: int(env.BACKUP_KEEP_WEEKLY, 5),
      monthly: int(env.BACKUP_KEEP_MONTHLY, 12),
      interval: int(env.BACKUP_KEEP_INTERVAL, 8),
      other: int(env.BACKUP_KEEP_OTHER, 10),
    },

    restoreTestDb: env.BACKUP_RESTORE_TEST_DB || "",
    preMigration: env.PRE_MIGRATION_BACKUP !== "false",
  },

  jobs: {
    enabled: env.JOBS_ENABLED !== undefined
      ? bool(env.JOBS_ENABLED)
      : !isTest,
    pollMs: int(env.JOBS_POLL_MS, 2000),
  },

  uploads: {
    maxImportBytes: int(env.MAX_IMPORT_MB, 15) * 1024 * 1024,
  },

  imageCheck: {
    timeoutMs: int(env.IMAGE_CHECK_TIMEOUT_MS, 8000),
  },
};

function assertProductionSafe() {
  const problems = [];

  if (
    !config.auth.jwtSecret ||
    config.auth.jwtSecret.length < 32 ||
    config.auth.jwtSecret.startsWith("replace-this")
  ) {
    problems.push(
      "JWT_SECRET must be set to a random string of at least 32 characters."
    );
  }

  if (!config.db.user || !config.db.database) {
    problems.push("DB_USER and DB_NAME (MySQL) must be set.");
  }

  // GET /api/metrics is off without a token; when on, the token must be strong.
  if (env.METRICS_TOKEN && env.METRICS_TOKEN.length < 32) {
    problems.push(
      "METRICS_TOKEN must be at least 32 random characters (or unset to turn /api/metrics off)."
    );
  }

  if (
    isProd &&
    config.owner.password &&
    config.owner.password === "Ixitek@2026"
  ) {
    problems.push(
      "OWNER_PASSWORD is still the published default. Set a new one."
    );
  }

  if (isProd && config.corsOrigins.includes("*")) {
    problems.push("CORS_ORIGIN must not be '*'.");
  }

  if (
    isProd &&
    !/^https:\/\//.test(env.PUBLIC_SITE_URL || "")
  ) {
    problems.push(
      "PUBLIC_SITE_URL must be set to the https:// address of the site (used in emails, sitemap and canonical links)."
    );
  }

  if (
    isProd &&
    env.RAZORPAY_KEY_ID &&
    !env.RAZORPAY_WEBHOOK_SECRET
  ) {
    problems.push(
      "RAZORPAY_WEBHOOK_SECRET must be set when Razorpay keys are configured (webhooks confirm payments if the browser closes)."
    );
  }

  if (
    isProd &&
    String(env.RAZORPAY_KEY_ID || "").startsWith("rzp_live_") &&
    !String(env.RAZORPAY_KEY_SECRET || "")
  ) {
    problems.push("RAZORPAY_KEY_SECRET is missing.");
  }

  if (
    isProd &&
    (env.EMAIL_PROVIDER || "none") === "log"
  ) {
    problems.push(
      "EMAIL_PROVIDER=log only prints emails; use smtp, resend, sendgrid or none in production."
    );
  }

  return problems;
}

/** Non-fatal production warnings (logged at start-up and visible in Admin → Monitoring). */
function productionWarnings() {
  const w = [];

  if (!isProd) return w;

  if (!env.EMAIL_PROVIDER || env.EMAIL_PROVIDER === "none") {
    w.push(
      "EMAIL_PROVIDER is not set — emails are sent only when a mailbox is saved in Admin → Finance → Emails."
    );
  }

  if (!env.RAZORPAY_KEY_ID) {
    w.push(
      "Razorpay is not configured — online payment is hidden; bank transfer and RFQ remain available."
    );
  }

  if (!env.BACKUP_DIR) {
    w.push(
      "BACKUP_DIR is not set — backups are stored inside the app folder and could be lost on redeploy."
    );
  }

  if (!config.storage.persistent) {
    w.push(
      "STORAGE_DIR is not set — uploads are stored inside the app folder and could be lost on redeploy."
    );
  }

  if (!env.BACKUP_RESTORE_TEST_DB) {
    w.push(
      "BACKUP_RESTORE_TEST_DB is not set — automated restore tests are disabled."
    );
  }

  return w;
}

module.exports = {
  config,
  assertProductionSafe,
  productionWarnings,
  storageDir,
  backendRoot,
};