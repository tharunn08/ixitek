// Admin → Catalog → Transceivers: import the transceiver CSV, see what is
// still to be confirmed for each product, preview the catalog and publish,
// either fully confirmed or, once approved, on an enquiry basis.
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.jsx";
import { useAdminAuth } from "../../../context/AdminAuthContext.jsx";
import { PageHeader, Btn, Card, Stat, Pill, Table, ErrorBanner, Notice, SearchInput, inputCls, useApi, num } from "../../../components/admin/kit/index.jsx";

const API = "/api/admin/catalog/transceivers";
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

export default function Transceivers() {
  const navigate = useNavigate();
  const { can } = useAdminAuth();
  const list = useApi(API);
  const [q, setQ] = useState("");
  const [range, setRange] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const s = list.data?.summary;
  const items = list.data?.items || [];
  const text = q.trim().toLowerCase();
  const rows = items.filter((i) => (!range || i.range === range) && (!text || `${i.name} ${i.partNumber || ""} ${i.range} ${i.subRange}`.toLowerCase().includes(text)));

  async function publish() {
    if (!window.confirm(`Publish ${plural(s.ready, "product")}? Customers will see ${s.ready === 1 ? "it" : "them"} immediately.`)) return;
    setBusy(true);
    setErr("");
    try {
      const { published } = await apiFetch(`${API}/publish-ready`, { method: "POST", body: {} });
      setMsg(`${plural(published, "product")} published.`);
      list.reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        icon="Zap"
        title="Transceivers"
        subtitle="Products are imported as drafts. Publish a product once its part number and every value marked TBC are confirmed, or earlier as enquiry-only when that is approved. Price and availability may stay open."
        actions={
          <>
            <a href="/catalog/optical-transceivers?preview=1" target="_blank" rel="noreferrer"><Btn icon="Eye">Preview catalog</Btn></a>
            {can("catalog.write") && <Btn variant="primary" icon="Check" disabled={busy || !s?.ready} onClick={publish}>Publish ready ({num(s?.ready ?? 0)})</Btn>}
          </>
        }
      />
      {msg && <Notice tone="green" icon="CheckCircle2">{msg}</Notice>}
      <ErrorBanner onRetry={list.error ? list.reload : undefined}>{err || list.error}</ErrorBanner>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Products" value={num(s?.products)} />
        <Stat label="Ranges" value={num(s?.ranges)} />
        <Stat label="Published" value={num(s?.published)} tone="green" />
        <Stat label="Enquiry-only" value={num(s?.enquiryOnly)} />
        <Stat label="Ready to publish" value={num(s?.ready)} tone="blue" />
        <Stat label="No part number" value={num(s?.withoutPartNumber)} tone="amber" />
      </div>

      {can("catalog.write") && s?.enquiryReady > 0 && <EnquiryOnlyCard items={items} onDone={(m) => (setMsg(m), list.reload())} />}
      {can("catalog.import") && <ImportCard onDone={(m) => (setMsg(m), list.reload())} />}

      <div className="flex flex-col gap-2 md:flex-row">
        <SearchInput value={q} onChange={setQ} placeholder="Search name, part number or range" className="md:w-96" />
        <select className={`${inputCls} md:w-64`} value={range} onChange={(e) => setRange(e.target.value)} aria-label="Range">
          <option value="">All ranges</option>
          {[...new Set(items.map((i) => i.range))].map((r) => <option key={r}>{r}</option>)}
        </select>
      </div>
      <Table
        loading={list.loading}
        rows={rows}
        empty={items.length ? "No product matches." : "No transceivers yet. Import the CSV above."}
        onRowClick={(r) => navigate(`/admin/catalog/products/${r.id}`)}
        columns={[
          { key: "range", label: "Range", render: (r) => <span className="whitespace-nowrap text-xs text-ink-500">{r.range}</span> },
          { key: "name", label: "Product", render: (r) => <span className="block max-w-md font-medium text-ink-800">{r.name}<span className="block text-xs font-normal text-ink-500">{r.subRange}</span></span> },
          { key: "pn", label: "Part number", render: (r) => (r.partNumber ? <span className="font-mono text-xs font-semibold text-ink-900">{r.partNumber}</span> : <Pill tone="amber">TBC</Pill>) },
          { key: "pending", label: "Still to confirm", render: (r) => <span className="block max-w-sm text-xs text-ink-600">{r.pending.filter((x) => x.blocksPublish).map((x) => x.label).join(", ") || "Nothing"}</span> },
          { key: "status", label: "Status", render: (r) => <Pill tone={r.enquiryOnly ? "amber" : r.status === "active" ? "green" : r.ready ? "blue" : "gray"}>{r.enquiryOnly ? "enquiry-only" : r.ready ? "ready" : r.status.replace(/_/g, " ")}</Pill> },
        ]}
      />
    </div>
  );
}

/** Choose a file → see what would change → import. */
function ImportCard({ onDone }) {
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function send(step, f) {
    const form = new FormData();
    form.append("file", f);
    setBusy(true);
    setErr("");
    try {
      return (await apiFetch(`${API}/${step}`, { method: "POST", form })).summary;
    } catch (e) {
      setErr(e.message);
      return null;
    } finally {
      setBusy(false);
    }
  }
  const reset = () => {
    setFile(null);
    setPlan(null);
    if (input.current) input.current.value = "";
  };
  async function choose(f) {
    if (!f) return;
    setFile(f);
    setPlan(await send("preview", f));
  }
  async function apply() {
    const r = await send("import", file);
    if (!r) return;
    reset();
    onDone(`Import finished: ${num(r.create)} added, ${num(r.update)} updated, ${num(r.unchanged)} unchanged.${r.unpublished ? ` ${plural(r.unpublished, "product")} went back to draft because a value is TBC again.` : ""}`);
  }
  const changes = plan ? plan.create + plan.update : 0;

  return (
    <Card title="Import from CSV">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <input ref={input} type="file" accept=".csv" className="hidden" aria-label="Transceiver CSV" onChange={(e) => choose(e.target.files[0])} />
          <Btn icon={busy ? "Loader2" : "Upload"} disabled={busy} onClick={() => input.current?.click()}>{file ? "Choose another file" : "Choose CSV"}</Btn>
          <span className="text-xs text-ink-500">{file ? file.name : "Use the same columns as the original file. Rows are matched by Range and Sub-range, so an updated file never creates duplicates."}</span>
        </div>
        <ErrorBanner>{err}</ErrorBanner>
        {plan && (
          <div className="flex flex-col gap-3 rounded-lg border border-ink-100 bg-ink-50/60 p-3 text-sm">
            <p className="text-ink-700"><b>{plural(plan.total, "row")}</b> in {plural(plan.ranges.length, "range")}: {num(plan.create)} new, {num(plan.update)} changed, {num(plan.unchanged)} unchanged, {num(plan.invalid)} with errors.</p>
            {plan.errors.length > 0 && (
              <ul className="flex flex-col gap-1 text-xs text-red-700">
                {plan.errors.map((e) => <li key={e.row}>Row {e.row}, {e.name || "no name"}: {e.errors.join("; ")}</li>)}
              </ul>
            )}
            {plan.missingFromFile.length > 0 && <p className="text-xs text-ink-600">Not in this file, will be kept: {plan.missingFromFile.join("; ")}</p>}
            {plan.warnings.length > 0 && (
              <ul className="flex flex-col gap-1 text-xs text-amber-800">
                {plan.warnings.map((w) => <li key={w.row}>Row {w.row}, {w.name}: {w.warnings.join("; ")}</li>)}
              </ul>
            )}
            <div className="flex gap-2">
              <Btn variant="primary" icon="Check" disabled={busy || plan.invalid > 0 || !changes} onClick={apply}>{plan.invalid ? "Correct the errors first" : changes ? `Import ${plural(changes, "product")}` : "Nothing to import"}</Btn>
              <Btn icon="X" disabled={busy} onClick={reset}>Cancel</Btn>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

/** Publish drafts that still have open values, for customers to enquire about. */
function EnquiryOnlyCard({ items, onDone }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ready = items.filter((i) => i.enquiryReady);
  const held = items.filter((i) => i.pending.some((p) => p.code === "supply") && !["active", "coming_soon"].includes(i.status));

  async function publish() {
    if (!window.confirm(`Publish ${plural(ready.length, "product")} as enquiry-only? Customers will see ${ready.length === 1 ? `${ready[0].name}` : "them"} immediately.`)) return;
    setBusy(true);
    setErr("");
    try {
      const r = await apiFetch(`${API}/publish-enquiry-only`, { method: "POST", body: { ids: ready.map((i) => i.id), note } });
      onDone(`${plural(r.published, "product")} published as enquiry-only.`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Publish as enquiry-only">
      <div className="flex flex-col gap-3 text-sm">
        <p className="max-w-3xl text-ink-600">Customers see the confirmed specifications, “Part number on request” and “Request Pricing”, and can send an enquiry. Values marked TBC stay hidden, and nothing can be ordered online. Import an updated CSV later to fill in the rest; the products stay published.</p>
        {held.length > 0 && <p className="text-ink-600">Stays hidden until supply is confirmed: {held.map((i) => i.subRange).join(", ")}.</p>}
        <ErrorBanner>{err}</ErrorBanner>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className={`${inputCls} sm:w-96`} aria-label="Approved by" placeholder="Approved by (name, date)" value={note} onChange={(e) => setNote(e.target.value)} />
          <Btn variant="primary" icon={busy ? "Loader2" : "Check"} disabled={busy || note.trim().length < 3} onClick={publish}>Publish {plural(ready.length, "product")} as enquiry-only</Btn>
        </div>
      </div>
    </Card>
  );
}

/** Product editor card: open values with a field to confirm each one. */
export function ConfirmationsCard({ product, onChange }) {
  const { can } = useAdminAuth();
  const [values, setValues] = useState({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const list = product.confirmations || [];
  if (!list.length) return null;
  const open = list.filter((c) => c.status === "pending");
  const blocking = open.filter((c) => c.blocksPublish).length;
  const NO_VALUE = ["compatibility", "supply", "sign_off", "price", "availability"];

  async function confirm(c) {
    setBusy(c.code);
    setErr("");
    try {
      await apiFetch(`${API}/${product.id}/confirmations/${c.code}`, { method: "PUT", body: { value: values[c.code] || "" } });
      onChange();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <Card title="Values to confirm" actions={blocking ? <Pill tone="amber">{num(blocking)} {["draft", "review"].includes(product.status) ? "before publishing" : "still open, enquiry-only"}</Pill> : <Pill tone="green">{["draft", "review"].includes(product.status) ? "can be published" : "all confirmed"}</Pill>}>
      <div className="flex flex-col gap-3">
        <ErrorBanner>{err}</ErrorBanner>
        <ul className="flex flex-col divide-y divide-ink-100">
          {list.map((c) => (
            <li key={c.code} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 text-sm">
                  <div className="font-semibold text-ink-800">{c.label}{!c.blocksPublish && <span className="font-normal text-ink-500"> (optional)</span>}</div>
                  <div className="text-xs text-ink-500">{c.status === "confirmed" ? c.confirmedValue || "Confirmed" : `In the file: ${c.sourceValue || "empty"}`}</div>
                </div>
                {c.status === "confirmed" && <Icon name="CheckCircle2" className="h-5 w-5 shrink-0 text-emerald-600" />}
              </div>
              {c.status === "pending" && can("catalog.write") && (
                <div className="flex gap-2">
                  <input className={inputCls} aria-label={c.label} placeholder={NO_VALUE.includes(c.code) ? "Note (optional)" : "Confirmed value"} value={values[c.code] || ""} onChange={(e) => setValues({ ...values, [c.code]: e.target.value })} />
                  <Btn size="sm" icon="Check" disabled={Boolean(busy) || (!NO_VALUE.includes(c.code) && !values[c.code]?.trim())} onClick={() => confirm(c)}>Confirm</Btn>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
