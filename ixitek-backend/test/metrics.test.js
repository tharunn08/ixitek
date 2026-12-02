// Unit tests for core/metrics.js — no database or network needed.
const { test } = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { createMetrics, routeLabel, DURATION_BUCKETS } = require("../src/core/metrics.js");

const TOKEN = "t".repeat(40);

/** Minimal req/res pair that behaves like Express for the middleware. */
function fakeRequest({ method = "GET", url = "/", baseUrl = "", route, headers = {} } = {}) {
  const req = { method, url, originalUrl: url, baseUrl, headers };
  if (route !== undefined) req.route = { path: route };
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.set = (k, v) => {
    res.headers[k.toLowerCase()] = v;
    return res;
  };
  res.send = (body) => {
    res.body = body;
    res.emit("finish");
  };
  return { req, res };
}

function clock(stepsNs) {
  let i = 0;
  let t = 0n;
  return () => {
    t += BigInt(stepsNs[Math.min(i, stepsNs.length - 1)]);
    i += 1;
    return t;
  };
}

test("routeLabel: uses the route pattern, never the raw URL", () => {
  assert.equal(routeLabel({ originalUrl: "/api/catalog/products/lc-lc-1m?x=1", baseUrl: "/api/catalog", route: { path: "/products/:slug" } }), "/api/catalog/products/:slug");
  assert.equal(routeLabel({ originalUrl: "/api/shop", baseUrl: "/api/shop", route: { path: "/" } }), "/api/shop");
  assert.equal(routeLabel({ originalUrl: "/api/health", baseUrl: "", route: { path: "/api/health" } }), "/api/health");
  assert.equal(routeLabel({ originalUrl: "/api/does/not/exist/123" }), "/api/*");
  assert.equal(routeLabel({ originalUrl: "/assets/index-abc123.js" }), "/assets/*");
  assert.equal(routeLabel({ originalUrl: "/products/some-slug", route: { path: /^\/(?!api\/).*/ } }), "page");
  assert.equal(routeLabel({ originalUrl: "/favicon.ico" }), "static");
});

test("middleware: counts requests and records durations in histogram buckets", async () => {
  // Each request reads the clock twice (start, finish): 0.02 s and 3 s apart.
  const m = createMetrics({ getToken: () => TOKEN, now: clock([0, 20e6, 0, 3e9]) });

  const a = fakeRequest({ url: "/api/catalog/products/x", baseUrl: "/api/catalog", route: "/products/:slug" });
  m.middleware(a.req, a.res, () => {});
  a.res.emit("finish");
  a.res.emit("close"); // close after finish must not double count

  const b = fakeRequest({ method: "POST", url: "/api/shop/checkout", baseUrl: "/api/shop", route: "/checkout" });
  b.res.statusCode = 500;
  m.middleware(b.req, b.res, () => {});
  b.res.emit("finish");

  const text = await m.render();
  assert.match(text, /http_requests_total\{method="GET",route="\/api\/catalog\/products\/:slug",status="200",status_class="2xx"\} 1/);
  assert.match(text, /http_requests_total\{method="POST",route="\/api\/shop\/checkout",status="500",status_class="5xx"\} 1/);
  // 0.02 s lands in the 0.025 bucket but not the 0.01 bucket.
  assert.match(text, /http_request_duration_seconds_bucket\{method="GET",route="\/api\/catalog\/products\/:slug",le="0.01"\} 0/);
  assert.match(text, /http_request_duration_seconds_bucket\{method="GET",route="\/api\/catalog\/products\/:slug",le="0.025"\} 1/);
  assert.match(text, /http_request_duration_seconds_bucket\{method="POST",route="\/api\/shop\/checkout",le="2.5"\} 0/);
  assert.match(text, /http_request_duration_seconds_bucket\{method="POST",route="\/api\/shop\/checkout",le="5"\} 1/);
  assert.match(text, /http_request_duration_seconds_count\{method="POST",route="\/api\/shop\/checkout"\} 1/);
  assert.match(text, /http_requests_in_flight 0/);
  assert.equal(DURATION_BUCKETS.length, 11);
});

test("middleware: aborted requests are counted as 499, unknown methods as OTHER", async () => {
  const m = createMetrics({ getToken: () => TOKEN });
  const r = fakeRequest({ method: "PROPFIND", url: "/api/x" });
  m.middleware(r.req, r.res, () => {});
  r.res.emit("close");
  const text = await m.render();
  assert.match(text, /http_requests_total\{method="OTHER",route="\/api\/\*",status="499",status_class="4xx"\} 1/);
});

test("middleware: the metrics scrape itself is not counted", async () => {
  const m = createMetrics({ getToken: () => TOKEN });
  const r = fakeRequest({ url: "/api/metrics" });
  m.middleware(r.req, r.res, () => {});
  r.res.emit("finish");
  assert.doesNotMatch(await m.render(), /route="\/api\/metrics"/);
});

test("render: process, event loop, build info and database gauges", async () => {
  const up = createMetrics({ dbPing: async () => true, version: "abc123" });
  const text = await up.render();
  for (const name of ["process_resident_memory_bytes", "nodejs_heap_used_bytes", "process_cpu_seconds_total", "process_start_time_seconds", "nodejs_eventloop_lag_p99_seconds"]) {
    assert.match(text, new RegExp(`^# TYPE ${name} `, "m"), name);
  }
  assert.match(text, /ixitek_build_info\{version="abc123",node_version="v\d+/);
  assert.match(text, /^ixitek_db_up 1$/m);

  const down = createMetrics({ dbPing: async () => { throw new Error("ECONNREFUSED"); } });
  assert.match(await down.render(), /^ixitek_db_up 0$/m);
});

test("render: label values are escaped", async () => {
  const m = createMetrics({});
  m.observe("GET", 'we"ird\\route\n', 200, 0.1);
  assert.match(await m.render(), /route="we\\"ird\\\\route\\n"/);
});

test("handler: 404 without a token configured, 404 with a wrong token, 200 with the right one", async () => {
  const notFound = (msg) => Object.assign(new Error(msg), { status: 404 });
  const call = async (metrics, headers) => {
    const { req, res } = fakeRequest({ url: "/api/metrics", headers });
    let error;
    await metrics.handler(notFound)(req, res, (err) => {
      error = err;
    });
    return { res, error };
  };

  const off = createMetrics({ getToken: () => undefined });
  assert.equal((await call(off, { authorization: "Bearer anything" })).error.status, 404);

  const on = createMetrics({ getToken: () => TOKEN });
  assert.equal((await call(on, {})).error.status, 404);
  assert.equal((await call(on, { authorization: `Bearer ${"x".repeat(40)}` })).error.status, 404);
  assert.equal((await call(on, { authorization: `Basic ${TOKEN}` })).error.status, 404);

  const ok = await call(on, { authorization: `Bearer ${TOKEN}` });
  assert.equal(ok.error, undefined);
  assert.match(ok.res.headers["content-type"], /^text\/plain; version=0\.0\.4/);
  assert.equal(ok.res.headers["cache-control"], "no-store");
  assert.match(ok.res.body, /# TYPE http_requests_total counter/);
});
