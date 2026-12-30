// mailAccount.js — the mailbox the site sends from.
//
// Two sources, in this order:
//   1. EMAIL_PROVIDER and its variables in the server environment.
//   2. A mailbox saved in Admin → Finance → Emails (owner only). Its password
//      is checked with the mail server first, stored encrypted, and never
//      returned by any API.
const settings = require("../../core/settings.js");
const secretBox = require("../../core/secretBox.js");
const { badRequest, conflict, validation } = require("../../core/errors.js");

const KEY = "email.smtp_account";
const PURPOSE = "smtp-password-v1";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

const envProvider = () => String(process.env.EMAIL_PROVIDER || "").trim().toLowerCase();

/** What to send with right now: { provider, source, from, smtp? }. */
async function active() {
  const provider = envProvider();
  if (provider) {
    return {
      provider, source: "environment", from: process.env.EMAIL_FROM || "",
      smtp: provider === "smtp" ? {
        host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: String(process.env.SMTP_SECURE || "false") === "true",
        user: process.env.SMTP_USER || "", pass: process.env.SMTP_PASS || "",
      } : null,
    };
  }
  const a = await settings.get(KEY);
  if (a && a.address) return { provider: "smtp", source: "admin", from: a.address, smtp: { host: a.host, port: a.port, secure: a.secure, user: a.address, pass: secretBox.open(PURPOSE, a.password), requireTLS: !a.secure } };
  return { provider: process.env.NODE_ENV === "production" ? "none" : "log", source: "none", from: "", smtp: null };
}

function transport(smtp) {
  return require("nodemailer").createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.secure, requireTLS: smtp.requireTLS || undefined,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
    tls: process.env.SMTP_TLS_REJECT_UNAUTHORIZED === "false" ? { rejectUnauthorized: false } : undefined,
  });
}

/** Mail server errors in words staff can act on. */
function explain(err, smtp) {
  const code = String((err && err.code) || "");
  if (code === "EAUTH") return `${smtp.host} did not accept this address and password. Use the password of the mailbox itself, not of the Hostinger account.`;
  if (["ETIMEDOUT", "ECONNECTION", "ESOCKET", "ECONNREFUSED", "ENOTFOUND", "EDNS"].includes(code)) return `No secure connection to ${smtp.host} on port ${smtp.port}. Check the mail server and the port.`;
  return `The mail server answered: ${String((err && err.message) || "unknown error").slice(0, 200)}`;
}

/** For the admin page. Never contains the password. */
async function view() {
  if (envProvider()) return { source: "environment", account: null };
  const a = await settings.get(KEY);
  if (!a || !a.address) return { source: "none", account: null };
  return { source: "admin", account: { address: a.address, host: a.host, port: a.port, secure: a.secure, readable: secretBox.open(PURPOSE, a.password) !== null, savedAt: a.savedAt } };
}

async function save(input, userId) {
  if (envProvider()) throw conflict("Email is set by EMAIL_PROVIDER on the server. Remove that variable to use a mailbox saved here.");
  const next = {
    address: String(input.address || "").trim().toLowerCase(), host: String(input.host || "").trim().toLowerCase(),
    port: Number(input.port), secure: input.secure === true,
  };
  const problems = {};
  if (!EMAIL_RE.test(next.address) || next.address.length > 254) problems.address = "Enter the full email address of the mailbox.";
  if (!HOST_RE.test(next.host)) problems.host = "Enter the mail server, for example smtp.hostinger.com.";
  if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) problems.port = "Enter a port between 1 and 65535.";
  const old = await settings.get(KEY);
  let password = typeof input.password === "string" ? input.password : "";
  if (password.length > 500) problems.password = "This password is too long.";
  if (!password) {
    // The saved password may only go to the server and mailbox it was saved for.
    const same = old && old.address === next.address && old.host === next.host && old.port === next.port && old.secure === next.secure;
    password = same ? secretBox.open(PURPOSE, old.password) : null;
    if (!password) problems.password = "Enter the password of this mailbox.";
  }
  if (Object.keys(problems).length) throw validation(problems);
  const smtp = { ...next, user: next.address, pass: password, requireTLS: !next.secure };
  const t = transport(smtp);
  try {
    await t.verify();
  } catch (err) {
    throw badRequest(explain(err, smtp));
  } finally {
    t.close();
  }
  await settings.set(KEY, { ...next, password: secretBox.seal(PURPOSE, password), savedAt: new Date().toISOString() }, userId);
  return { before: old ? { address: old.address, host: old.host, port: old.port, secure: old.secure } : null, after: next };
}

async function remove(userId) {
  const old = await settings.get(KEY);
  if (!old || !old.address) return null;
  await settings.set(KEY, null, userId);
  return { address: old.address, host: old.host, port: old.port, secure: old.secure };
}

module.exports = { active, transport, explain, view, save, remove };
