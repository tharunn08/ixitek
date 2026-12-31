#!/usr/bin/env python3
"""Generates the Grafana dashboards in ../dashboards from code.

Dashboards as code: edit this file, run `python3 build_dashboards.py`, commit
both. CI checks the committed JSON matches (python3 build_dashboards.py --check).
"""
import json
import pathlib
import sys

DS = {"type": "prometheus", "uid": "prometheus"}
OUT = pathlib.Path(__file__).resolve().parent.parent / "dashboards"

UP_DOWN = [{"type": "value", "options": {
    "0": {"text": "DOWN", "color": "red", "index": 0},
    "1": {"text": "UP", "color": "green", "index": 1}}}]
LIVE_IDLE = [{"type": "value", "options": {
    "0": {"text": "idle", "color": "text", "index": 0},
    "1": {"text": "LIVE", "color": "green", "index": 1}}}]


class Board:
    def __init__(self, uid, title, description):
        self.uid, self.title, self.description = uid, title, description
        self.panels, self.y, self.x, self.row_h, self.next_id = [], 0, 0, 0, 1

    def _place(self, w, h):
        if self.x + w > 24:
            self.y += self.row_h
            self.x, self.row_h = 0, 0
        pos = {"x": self.x, "y": self.y, "w": w, "h": h}
        self.x += w
        self.row_h = max(self.row_h, h)
        return pos

    def row(self, title):
        if self.x:
            self.y += self.row_h
            self.x, self.row_h = 0, 0
        self.panels.append({"id": self.next_id, "type": "row", "title": title, "collapsed": False,
                            "gridPos": {"x": 0, "y": self.y, "w": 24, "h": 1}, "panels": []})
        self.next_id += 1
        self.y += 1

    def add(self, panel, w, h):
        panel = {"id": self.next_id, "datasource": DS, "gridPos": self._place(w, h), **panel}
        for i, t in enumerate(panel.get("targets", [])):
            t.setdefault("refId", chr(65 + i))
            t.setdefault("datasource", DS)
        self.next_id += 1
        self.panels.append(panel)

    def json(self):
        return {
            "uid": self.uid, "title": self.title, "description": self.description,
            "tags": ["ixitek", "managed-by-code"], "editable": False, "timezone": "browser",
            "schemaVersion": 39, "version": 1, "refresh": "1m", "graphTooltip": 1,
            "time": {"from": "now-24h", "to": "now"},
            "annotations": {"list": []}, "templating": {"list": []},
            "links": [{"title": "Runbook", "type": "link", "targetBlank": True,
                       "url": "https://github.com/tharunn08/ixitek/blob/main/monitoring/README.md"}],
            "panels": self.panels,
        }


def stat(title, expr, legend="", unit="none", mappings=None, thresholds=None, decimals=None,
         text_mode="value_and_name", description="", instant=True, color_mode="background"):
    defaults = {"unit": unit, "color": {"mode": "thresholds"},
                "thresholds": {"mode": "absolute", "steps": thresholds or [{"color": "text", "value": None}]}}
    if mappings:
        defaults["mappings"] = mappings
    if decimals is not None:
        defaults["decimals"] = decimals
    return {"type": "stat", "title": title, "description": description,
            "targets": [{"expr": expr, "legendFormat": legend, "instant": instant, "range": not instant}],
            "fieldConfig": {"defaults": defaults, "overrides": []},
            "options": {"reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
                        "colorMode": color_mode, "graphMode": "none", "textMode": text_mode,
                        "justifyMode": "auto", "orientation": "auto", "wideLayout": True}}


def series(title, targets, unit="none", description="", min_zero=True, decimals=None):
    defaults = {"unit": unit, "color": {"mode": "palette-classic"},
                "custom": {"lineWidth": 2, "fillOpacity": 0, "showPoints": "never", "spanNulls": False,
                           "axisSoftMin": 0 if min_zero else None, "drawStyle": "line"}}
    if decimals is not None:
        defaults["decimals"] = decimals
    return {"type": "timeseries", "title": title, "description": description,
            "targets": [{"expr": e, "legendFormat": l} for e, l in targets],
            "fieldConfig": {"defaults": defaults, "overrides": []},
            "options": {"legend": {"displayMode": "list", "placement": "bottom", "showLegend": True},
                        "tooltip": {"mode": "multi", "sort": "desc"}}}


def bars(title, expr, legend, unit="none", description="", decimals=None):
    defaults = {"unit": unit, "color": {"mode": "fixed", "fixedColor": "blue"},
                "thresholds": {"mode": "absolute", "steps": [{"color": "blue", "value": None}]}}
    if decimals is not None:
        defaults["decimals"] = decimals
    return {"type": "bargauge", "title": title, "description": description,
            "targets": [{"expr": expr, "legendFormat": legend, "instant": True, "range": False}],
            "fieldConfig": {"defaults": defaults, "overrides": []},
            "options": {"reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
                        "orientation": "horizontal", "displayMode": "basic", "showUnfilled": True,
                        "valueMode": "text", "namePlacement": "top", "sizing": "auto"}}


# ── Websites ───────────────────────────────────────────────────────────────
def sites():
    b = Board("ixitek-sites", "Websites — uptime", "Health checks of every site from the AWS server (blackbox_exporter).")
    b.add(stat("Status now", 'probe_success{job="sites"}', "{{site}}", mappings=UP_DOWN,
               thresholds=[{"color": "red", "value": None}, {"color": "green", "value": 1}],
               description="UP = the site's /api/health answered 2xx over HTTPS in the last check."), 24, 5)
    b.add(stat("Uptime in the selected range", 'avg_over_time(probe_success{job="sites"}[$__range]) * 100', "{{site}}",
               unit="percent", decimals=2, color_mode="value",
               thresholds=[{"color": "red", "value": None}, {"color": "orange", "value": 99}, {"color": "green", "value": 99.9}]), 24, 5)
    b.add(series("Response time", [('probe_duration_seconds{job="sites"}', "{{site}}")], unit="s",
                 description="Full check time: DNS + TLS + server response."), 16, 9)
    b.add(stat("HTTPS certificate — days left", '(probe_ssl_earliest_cert_expiry{job="sites"} - time()) / 86400', "{{site}}",
               decimals=0, color_mode="value", text_mode="value_and_name",
               thresholds=[{"color": "red", "value": None}, {"color": "orange", "value": 7}, {"color": "green", "value": 14}]), 8, 9)
    b.add(series("HTTP status code", [('probe_http_status_code{job="sites"}', "{{site}}")], min_zero=False,
                 description="0 means no answer at all (timeout, DNS or TLS failure)."), 24, 7)
    return b


# ── Application ────────────────────────────────────────────────────────────
def app():
    j = 'job="ixitek-app"'
    b = Board("ixitek-app", "IXITEK — application", "Requests, errors, latency and runtime health of the IXITEK app (blue/green).")
    b.row("Traffic")
    b.add(stat("Live color", f'up{{{j}}}', "{{color}}", mappings=LIVE_IDLE,
               thresholds=[{"color": "text", "value": None}, {"color": "green", "value": 1}],
               description="Blue/green deploys: one color serves traffic, the other is idle."), 6, 5)
    b.add(stat("Version", f'max by (version) (ixitek_build_info{{{j}}})', "{{version}}", text_mode="name",
               color_mode="none", description="Git commit of the running image."), 6, 5)
    b.add(stat("Requests / s", f'sum(rate(http_requests_total{{{j}}}[5m]))', unit="reqps", decimals=2, color_mode="value"), 4, 5)
    b.add(stat("Server errors (5xx)", f'100 * (sum(rate(http_requests_total{{{j},status_class="5xx"}}[5m])) or vector(0)) / clamp_min(sum(rate(http_requests_total{{{j}}}[5m])), 0.0001)',
               unit="percent", decimals=2, color_mode="value",
               thresholds=[{"color": "green", "value": None}, {"color": "orange", "value": 1}, {"color": "red", "value": 5}]), 4, 5)
    b.add(stat("Database", f'max(ixitek_db_up{{{j}}})', mappings=UP_DOWN, text_mode="value",
               thresholds=[{"color": "red", "value": None}, {"color": "green", "value": 1}]), 4, 5)
    b.add(series("Requests by status class", [(f'sum by (status_class) (rate(http_requests_total{{{j}}}[$__rate_interval]))', "{{status_class}}")],
                 unit="reqps"), 12, 8)
    b.add(series("Response time (all API routes)", [
        (f'histogram_quantile(0.50, sum by (le) (rate(http_request_duration_seconds_bucket{{{j},route!~"/assets/.*|static"}}[$__rate_interval])))', "p50"),
        (f'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{{{j},route!~"/assets/.*|static"}}[$__rate_interval])))', "p95"),
        (f'histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{{{j},route!~"/assets/.*|static"}}[$__rate_interval])))', "p99"),
    ], unit="s"), 12, 8)
    b.row("Routes")
    b.add(bars("Busiest routes (req/s)", f'topk(10, sum by (route) (rate(http_requests_total{{{j}}}[$__range])))', "{{route}}",
               unit="reqps", decimals=3), 12, 10)
    b.add(bars("Slowest routes (p95)", f'topk(10, histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket{{{j}}}[$__range]))))',
               "{{route}}", unit="s", decimals=3), 12, 10)
    b.row("Runtime")
    b.add(series("Memory", [(f'process_resident_memory_bytes{{{j}}}', "RSS {{color}}"),
                            (f'nodejs_heap_used_bytes{{{j}}}', "heap used {{color}}")], unit="bytes"), 8, 8)
    b.add(series("Event-loop delay (p99)", [(f'nodejs_eventloop_lag_p99_seconds{{{j}}}', "{{color}}")], unit="s",
                 description="Above ~0.1 s the app feels sluggish; alert at 0.5 s."), 8, 8)
    b.add(series("Database ping", [(f'ixitek_db_ping_seconds{{{j}}}', "{{color}}")], unit="s"), 8, 8)
    return b


# ── Server ─────────────────────────────────────────────────────────────────
def host():
    j = 'job="node"'
    root = f'{j},mountpoint="/"'
    b = Board("ixitek-host", "AWS server — EC2 host", "CPU, memory, disk and network of the EC2 app server (node_exporter).")
    b.add(stat("CPU busy", f'100 * (1 - avg(rate(node_cpu_seconds_total{{{j},mode="idle"}}[5m])))', unit="percent", decimals=0,
               color_mode="value", thresholds=[{"color": "green", "value": None}, {"color": "orange", "value": 70}, {"color": "red", "value": 90}]), 6, 5)
    b.add(stat("Memory used", f'100 * (1 - node_memory_MemAvailable_bytes{{{j}}} / node_memory_MemTotal_bytes{{{j}}})', unit="percent", decimals=0,
               color_mode="value", thresholds=[{"color": "green", "value": None}, {"color": "orange", "value": 80}, {"color": "red", "value": 90}]), 6, 5)
    b.add(stat("Disk used (/)", f'100 * (1 - node_filesystem_avail_bytes{{{root}}} / node_filesystem_size_bytes{{{root}}})', unit="percent", decimals=0,
               color_mode="value", thresholds=[{"color": "green", "value": None}, {"color": "orange", "value": 85}, {"color": "red", "value": 95}]), 6, 5)
    b.add(stat("Up for", f'time() - node_boot_time_seconds{{{j}}}', unit="s", decimals=0, color_mode="none", text_mode="value"), 6, 5)
    b.add(series("CPU", [(f'100 * (1 - avg(rate(node_cpu_seconds_total{{{j},mode="idle"}}[$__rate_interval])))', "busy %"),
                         (f'100 * avg(rate(node_cpu_seconds_total{{{j},mode="steal"}}[$__rate_interval]))', "steal % (throttled by AWS)")],
                 unit="percent"), 12, 8)
    b.add(series("Memory", [(f'node_memory_MemTotal_bytes{{{j}}} - node_memory_MemAvailable_bytes{{{j}}}', "used"),
                            (f'node_memory_MemTotal_bytes{{{j}}}', "total")], unit="bytes"), 12, 8)
    b.add(series("Disk free (/)", [(f'node_filesystem_avail_bytes{{{root}}}', "free")], unit="bytes"), 12, 8)
    b.add(series("Network", [(f'sum(rate(node_network_receive_bytes_total{{{j},device!~"lo|docker.*|veth.*|br-.*"}}[$__rate_interval]))', "in"),
                             (f'sum(rate(node_network_transmit_bytes_total{{{j},device!~"lo|docker.*|veth.*|br-.*"}}[$__rate_interval]))', "out")],
                 unit="Bps"), 12, 8)
    return b


def main():
    check = "--check" in sys.argv
    stale = []
    for board in (sites(), app(), host()):
        path = OUT / f"{board.uid}.json"
        text = json.dumps(board.json(), indent=2) + "\n"
        if check:
            if not path.exists() or path.read_text() != text:
                stale.append(path.name)
        else:
            path.write_text(text)
            print(f"wrote {path.relative_to(OUT.parent.parent)}")
    if stale:
        print("Dashboards are out of date — run: python3 monitoring/grafana/tools/build_dashboards.py", stale)
        sys.exit(1)


if __name__ == "__main__":
    main()
