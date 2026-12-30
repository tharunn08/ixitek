// keepAwake.js — keeps the host from stopping the app while it is working.
//
// Hostinger (LiteSpeed) stops a Node app that gets no request for five
// minutes, even in the middle of background work. While something holds this
// module, the app opens its own health page through the public address, so the
// host sees traffic. Without a holder nothing is sent and the app may sleep;
// the next visitor wakes it.
const { config } = require("./config.js");
const log = require("./logger.js");

const EVERY_MS = 2 * 60 * 1000;
let holders = 0;
let timer = null;
let warned = false;

const publicUrl = () => (config.isProd ? String(process.env.PUBLIC_SITE_URL || "").replace(/\/+$/, "") : "");

async function ping(url) {
  try {
    const res = await fetch(`${url}/api/health?awake=${Date.now()}`, { headers: { "Cache-Control": "no-cache", "User-Agent": "Ixitek-KeepAwake/1.0" }, signal: AbortSignal.timeout(20000) });
    await res.arrayBuffer();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    warned = false;
  } catch (err) {
    if (!warned) log.warn("[keep-awake] the app could not reach its own public address; the host may stop it during long work", { err: err.message });
    warned = true;
  }
}

/** Keep the app awake until the returned function is called. */
function hold({ url = publicUrl(), everyMs = EVERY_MS } = {}) {
  holders += 1;
  if (!timer && url) {
    timer = setInterval(() => ping(url), everyMs);
    timer.unref();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    if (!holders && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

module.exports = { hold };
