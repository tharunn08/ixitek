// Admin → Ixitek University → Certificates
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { API_BASE, apiDownload } from "../../../lib/api.js";
import { Btn, ErrorBanner, PageHeader, Pagination, SearchInput, Table, dt, inputCls, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, ConfirmDialog, Scope, Status, StudentLink, send, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";

const PAGE = 25;
export default function Certificates() {
  const can = useCan();
  const tree = useTree();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("q") || "");
  const dq = useDebounced(q);
  const [status, setStatus] = useState("");
  const [course, setCourse] = useState("");
  const [page, setPage] = useState(1);
  const [act, setAct] = useState(null);
  useEffect(() => setPage(1), [dq, status, course]);
  const list = useApi(`${A}/certificates?${new URLSearchParams({ q: dq, status, course, page, limit: PAGE })}`);
  const { run, busy, error } = useRun();
  const pdf = (c) => `/api/university/certificates/${c.certificateNo}/pdf`;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="Award" title="Certificates" subtitle="Issued automatically when a learner has completed every lesson and passed every exam of a course." />
      <div className="flex flex-col gap-2 md:flex-row"><SearchInput value={q} onChange={setQ} placeholder="Certificate number, name, email or mobile" className="md:w-96" /><select className={`${inputCls} md:w-40`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="valid">Valid</option><option value="revoked">Revoked</option><option value="replaced">Replaced</option></select><Scope tree={tree} levels={1} value={{ course }} onChange={(v) => setCourse(v.course)} /></div>
      <ErrorBanner onRetry={list.reload}>{list.error || error}</ErrorBanner>
      <Table loading={list.loading} rows={list.data?.certificates} empty="No certificates here yet." columns={[
        { key: "no", label: "Certificate", render: (c) => <a href={`/university/verify/${c.certificateNo}`} target="_blank" rel="noreferrer" className="whitespace-nowrap font-mono text-xs font-semibold text-brand-700 hover:underline" title="Open the public check page">{c.certificateNo}</a> },
        { key: "holder", label: "Holder", render: (c) => <div><StudentLink s={{ id: c.studentId, name: c.holder }} /><div className="text-xs text-ink-500">{c.email}</div></div> },
        { key: "course", label: "Course", render: (c) => <div>{c.award || c.course}{c.award && <div className="text-xs text-ink-500">{c.course}</div>}</div> },
        { key: "issuedAt", label: "Issued", render: (c) => <span className="whitespace-nowrap text-xs text-ink-500">{dt(c.issuedAt)}</span> },
        { key: "status", label: "Status", render: (c) => <div className="text-xs"><Status s={c.status} />{c.reason && <p className="mt-0.5 max-w-52 text-ink-600">{c.reason}</p>}{c.changedAt && <p className="text-ink-500">{c.changedBy}, {dt(c.changedAt)}</p>}{c.replacedBy && <p className="text-ink-500">Now {c.replacedBy}</p>}</div> },
        { key: "act", label: "", render: (c) => <div className="flex flex-wrap gap-1.5"><Btn size="sm" icon="Download" disabled={busy} onClick={() => run(() => apiDownload(pdf(c), `${c.certificateNo}.pdf`))}>PDF</Btn><a href={`${API_BASE}${pdf(c)}?view=1`} target="_blank" rel="noreferrer" className="focus-ring inline-flex items-center rounded-lg px-2.5 py-1.5 text-xs font-semibold text-ink-600 hover:bg-ink-100">Print</a>{can.certificates && c.status === "valid" && <Btn size="sm" variant="ghost" onClick={() => setAct({ c, kind: "revoke" })}>Revoke</Btn>}{can.certificates && c.status !== "replaced" && !c.replacedBy && <Btn size="sm" variant="ghost" onClick={() => setAct({ c, kind: "reissue" })}>Reissue</Btn>}</div> },
      ]} />
      <Pagination page={page} limit={PAGE} total={list.data?.total} onPage={setPage} />
      <ConfirmDialog open={Boolean(act)} onClose={() => setAct(null)} title={act?.kind === "revoke" ? `Revoke ${act.c.certificateNo}?` : `Reissue ${act?.c.certificateNo}?`} confirm={act?.kind === "revoke" ? "Revoke" : "Reissue"} danger={act?.kind === "revoke"} reason onConfirm={async (reason) => (await send(`/certificates/${act.c.id}/${act.kind}`, { reason }), list.reload())}>
        <p>{act?.kind === "revoke" ? "Everyone who checks this number or its QR code sees that it was revoked. This cannot be undone, but you can reissue it." : "The learner gets a new number, with the name currently in the student record, by email. The old number shows that it was replaced."}</p>
      </ConfirmDialog>
    </div>
  );
}
