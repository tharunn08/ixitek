// metrics.js — Prometheus metrics for the IXITEK app, with no extra
// dependencies. Exposes GET /api/metrics in the Prometheus text format.
//
// Security: the endpoint is OFF unless METRICS_TOKEN is set, and then it
// only answers requests that send `Authorization: Bearer <METRICS_TOKEN>`.
// Anything else gets the normal API 404, so the public site reveals nothing.
// (On the EC2 host every request — public or Prometheus — reaches the
// container from the Docker bridge, so an IP allow-list cannot tell them
// apart; a token can.)
//
// Labels are kept low-cardinality: the route *pattern* (e.g.
// /api/catalog/products/:slug), never the raw URL.
const crypto = require("crypto");
const { monitorEventLoopDelay } = require("perf_hooks");

const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const METRICS_PATH = "/api/metrics";

function escapeLabel(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function labelString(labels) {
  const parts = Object.keys(labels).map((k) => `${k}="${escapeLabel(labels[k])}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
}

/** Route pattern for a finished request — bounded set of values. */
function routeLabel(req) {
  const url = String(req.originalUrl || req.url || "").split("?")[0];
  const route = req.route;
  if (route && typeof route.path === "string") {
    const full = `${req.baseUrl || ""}${route.path === "/" && req.baseUrl ? "" : route.path}`;
    return full || "/";
  }
  if (url.startsWith("/assets/")) return "/assets/*";
  if (url.startsWith("/api/")) return "/api/*"; // unmatched API path (404) — never the raw URL
  if (route) return "page"; // regex route = the React app shell
  return "static";
}

function statusClass(code) {
  return `${Math.floor(Number(code) / 100)}xx`;
}

function createMetrics({ dbPing, version = process.env.APP_VERSION || "unknown", getToken = () => process.env.METRICS_TOKEN, now = () => process.hrtime.bigint() } = {}) {
  const requestCounts = new Map(); // "method|route|status" -> count
  const histograms = new Map(); // "method|route" -> { buckets: number[], sum, count }
  const startedAt = Date.now() / 1000;
  let inFlight = 0;
  let loop = null;

  function eventLoop() {
    if (!loop) {
      loop = monitorEventLoopDelay({ resolution: 20 });
      loop.enable();
    }
    return loop;
  }

  function observe(method, route, status, seconds) {
    const countKey = `${method}|${route}|${status}`;
    requestCounts.set(countKey, (requestCounts.get(countKey) || 0) + 1);
    const histKey = `${method}|${route}`;
    let h = histograms.get(histKey);
    if (!h) {
      h = { buckets: new Array(DURATION_BUCKETS.length).fill(0), sum: 0, count: 0 };
      histograms.set(histKey, h);
    }
    for (let i = 0; i < DURATION_BUCKETS.length; i++) if (seconds <= DURATION_BUCKETS[i]) h.buckets[i] += 1;
    h.sum += seconds;
    h.count += 1;
  }

  /** Express middleware: times every request except the metrics scrape itself. */
  function middleware(req, res, next) {
    if ((req.originalUrl || req.url || "").startsWith(METRICS_PATH)) return next();
    const start = now();
    inFlight += 1;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      inFlight -= 1;
      const method = METHODS.has(req.method) ? req.method : "OTHER";
      const seconds = Number(now() - start) / 1e9;
      observe(method, routeLabel(req), res.statusCode, seconds);
    };
    res.on("finish", finish);
    res.on("close", () => {
      if (!done) {
        // Client went away before the response finished — count it as 499 like nginx.
        done = true;
        inFlight -= 1;
        const method = METHODS.has(req.method) ? req.method : "OTHER";
        observe(method, routeLabel(req), 499, Number(now() - start) / 1e9);
      }
    });
    next();
  }

  function authorized(req) {
    const token = getToken();
    if (!token) return false;
    const header = String(req.headers.authorization || "");
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return false;
    // Compare fixed-length digests so the check takes the same time for any input.
    const a = crypto.createHash("sha256").update(match[1].trim()).digest();
    const b = crypto.createHash("sha256").update(String(token)).digest();
    return crypto.timingSafeEqual(a, b);
  }

  async function dbStatus() {
    if (!dbPing) return null;
    const t0 = now();
    let up = false;
    try {
      up = Boolean(
        await Promise.race([dbPing(), new Promise((resolve) => setTimeout(() => resolve(false), 2000).unref())])
      );
    } catch {
      up = false;
    }
    return { up, seconds: Number(now() - t0) / 1e9 };
  }

  async function render() {
    const lines = [];
    const metric = (name, type, help) => {
      lines.push(`# HELP ${name} ${help}`);
      lines.push(`# TYPE ${name} ${type}`);
    };

    metric("ixitek_build_info", "gauge", "Build information; always 1.");
    lines.push(`ixitek_build_info${labelString({ version, node_version: process.version })} 1`);

    metric("http_requests_total", "counter", "HTTP requests handled, by method, route pattern and status code.");
    for (const [key, value] of requestCounts) {
      const [method, route, status] = key.split("|");
      lines.push(`http_requests_total${labelString({ method, route, status, status_class: statusClass(status) })} ${value}`);
    }

    metric("http_request_duration_seconds", "histogram", "HTTP request duration in seconds, by method and route pattern.");
    for (const [key, h] of histograms) {
      const [method, route] = key.split("|");
      DURATION_BUCKETS.forEach((le, i) => {
        lines.push(`http_request_duration_seconds_bucket${labelString({ method, route, le })} ${h.buckets[i]}`);
      });
      lines.push(`http_request_duration_seconds_bucket${labelString({ method, route, le: "+Inf" })} ${h.count}`);
      lines.push(`http_request_duration_seconds_sum${labelString({ method, route })} ${h.sum}`);
      lines.push(`http_request_duration_seconds_count${labelString({ method, route })} ${h.count}`);
    }

    metric("http_requests_in_flight", "gauge", "Requests currently being handled.");
    lines.push(`http_requests_in_flight ${inFlight}`);

    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    metric("process_resident_memory_bytes", "gauge", "Resident memory size in bytes.");
    lines.push(`process_resident_memory_bytes ${mem.rss}`);
    metric("nodejs_heap_used_bytes", "gauge", "V8 heap used in bytes.");
    lines.push(`nodejs_heap_used_bytes ${mem.heapUsed}`);
    metric("nodejs_heap_total_bytes", "gauge", "V8 heap total in bytes.");
    lines.push(`nodejs_heap_total_bytes ${mem.heapTotal}`);
    metric("process_cpu_seconds_total", "counter", "User + system CPU time spent, in seconds.");
    lines.push(`process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`);
    metric("process_start_time_seconds", "gauge", "Process start time since the Unix epoch, in seconds.");
    lines.push(`process_start_time_seconds ${Math.floor(startedAt)}`);

    const h = eventLoop();
    const toSeconds = (ns) => (Number.isFinite(ns) ? ns / 1e9 : 0);
    metric("nodejs_eventloop_lag_p99_seconds", "gauge", "99th percentile event-loop delay since the previous scrape.");
    lines.push(`nodejs_eventloop_lag_p99_seconds ${toSeconds(h.percentile(99))}`);
    metric("nodejs_eventloop_lag_mean_seconds", "gauge", "Mean event-loop delay since the previous scrape.");
    lines.push(`nodejs_eventloop_lag_mean_seconds ${toSeconds(h.mean)}`);
    h.reset();

    const dbState = await dbStatus();
    if (dbState) {
      metric("ixitek_db_up", "gauge", "1 if the database answered a ping during this scrape, else 0.");
      lines.push(`ixitek_db_up ${dbState.up ? 1 : 0}`);
      metric("ixitek_db_ping_seconds", "gauge", "Time the database ping took, in seconds.");
      lines.push(`ixitek_db_ping_seconds ${dbState.seconds}`);
    }

    return `${lines.join("\n")}\n`;
  }

  /** GET /api/metrics handler. `notFound` builds the app's normal 404 error. */
  function handler(notFound) {
    return async (req, res, next) => {
      if (!authorized(req)) return next(notFound ? notFound("API route not found.") : undefined);
      try {
        const body = await render();
        res.set("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
        res.set("Cache-Control", "no-store");
        res.send(body);
      } catch (err) {
        next(err);
      }
    };
  }

  return { middleware, handler, render, authorized, observe, path: METRICS_PATH };
}

module.exports = { createMetrics, routeLabel, DURATION_BUCKETS };
