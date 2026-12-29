// keys.js — secrets for private video delivery.
//  • Each HLS rendition has its own random AES-128 key. Keys are stored sealed
//    (AES-256-GCM) in MySQL, never next to the segments and never in the clear.
//  • Playback URLs carry a short-lived HMAC token bound to one playback
//    session and one user.
// The master secret is MEDIA_KEY_SECRET, or JWT_SECRET when that is not set.
// Keys sealed with JWT_SECRET stay readable after MEDIA_KEY_SECRET is added.
const crypto = require("crypto");
const { config } = require("../../../core/config.js");

const secrets = () => [process.env.MEDIA_KEY_SECRET, config.auth.jwtSecret].filter(Boolean);
function derive(purpose, secret = secrets()[0]) {
  if (!secret) throw new Error("MEDIA_KEY_SECRET or JWT_SECRET must be set.");
  return Buffer.from(crypto.hkdfSync("sha256", secret, "ixitek-university", purpose, 32));
}
const keyId = (key) => crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);

function seal(plain) {
  const iv = crypto.randomBytes(12);
  const master = derive("media-key-v1");
  const c = crypto.createCipheriv("aes-256-gcm", master, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { kid: keyId(master), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), ct: ct.toString("base64") };
}

function open(sealed) {
  const master = sealed && secrets().map((s) => derive("media-key-v1", s)).find((k) => keyId(k) === sealed.kid);
  if (!master) throw new Error("This video was encrypted with a different MEDIA_KEY_SECRET. Process it again from Admin → Video Library.");
  const d = crypto.createDecipheriv("aes-256-gcm", master, Buffer.from(sealed.iv, "base64"));
  d.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(sealed.ct, "base64")), d.final()]);
}

const TOKEN_TTL_MS = 5 * 60 * 1000;
const sign = (body) => crypto.createHmac("sha256", derive("stream-token-v1")).update(body).digest("base64url");

/** `<session>.<user>.<expiry>.<signature>` */
function streamToken(sessionId, userId, ttlMs = TOKEN_TTL_MS) {
  const body = `${sessionId}.${userId}.${(Date.now() + ttlMs).toString(36)}`;
  return `${body}.${sign(body)}`;
}

/** Returns { sessionId, userId } or null when the token is forged or expired. */
function readStreamToken(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 4) return null;
  const expected = Buffer.from(sign(parts.slice(0, 3).join(".")));
  const given = Buffer.from(parts[3]);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  if (!(parseInt(parts[2], 36) > Date.now())) return null;
  return { sessionId: parts[0], userId: parts[1] };
}

module.exports = { seal, open, streamToken, readStreamToken, TOKEN_TTL_MS };
