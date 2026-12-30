// secretBox.js — encrypts small secrets before they are stored in MySQL
// (AES-256-GCM). The key is derived from JWT_SECRET, which exists only in the
// server environment, so a database dump alone does not reveal the value.
// When JWT_SECRET changes, stored secrets have to be entered again.
const crypto = require("crypto");
const { config } = require("./config.js");

function derive(purpose) {
  if (!config.auth.jwtSecret) throw new Error("JWT_SECRET must be set.");
  return Buffer.from(crypto.hkdfSync("sha256", config.auth.jwtSecret, "ixitek-secret-box", purpose, 32));
}

function seal(purpose, text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", derive(purpose), iv);
  const ct = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), ct: ct.toString("base64") };
}

/** Returns the text, or null when it was sealed with another JWT_SECRET or altered. */
function open(purpose, box) {
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", derive(purpose), Buffer.from(box.iv, "base64"));
    d.setAuthTag(Buffer.from(box.tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(box.ct, "base64")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

module.exports = { seal, open };
