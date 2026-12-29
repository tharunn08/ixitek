// Admin → Ixitek University → Retake requests
import { useEffect, useState } from "react";
import { day } from "../../../lib/university.js";
import { Btn, ErrorBanner, Field, Modal, PageHeader, Pagination, SearchInput, Table, dt, inputCls, useApi, useDebounced } from "../../../components/admin/kit/index.jsx";
import { A, Scope, Status, StudentLink, send, useCan, useRun, useTree } from "../../../components/admin/university/shared.jsx";

const PAGE = 25;
export default function Retakes() {
  const can = useCan();
  const tree = useTree();
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [scope, setScope] = useState({ course: "", module: "", lesson: "" });
  const [page, setPage] = useState(1);
  const [act, setAct] = useState(null);
  useEffect(() => setPage(1), [status, dq, scope]);
  const list = useApi(`${A}/retakes?${new URLSearchParams({ status, q: dq, course: scope.course, lesson: scope.lesson, page, limit: PAGE })}`);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="RotateCcw" title="Retake requests" subtitle="Learners below the pass mark ask for another attempt. One approval allows one attempt. Every attempt and decision is kept." />
      <div className="flex flex-col gap-2 xl:flex-row"><SearchInput value={q} onChange={setQ} placeholder="Name, mobile or email" className="xl:w-64" /><select className={`${inputCls} xl:w-40`} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All requests</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select><Scope tree={tree} value={scope} onChange={setScope} /></div>
      <ErrorBanner onRetry={list.reload}>{list.error}</ErrorBanner>
      <Table loading={list.loading} rows={list.data?.requests} empty="No retake requests." columns={[
        { key: "student", label: "Student", render: (r) => <div><StudentLink s={r.student} /><div className="text-xs text-ink-500">{r.student.email}<br />{r.student.mobile}</div></div> },
        { key: "lesson", label: "Course and lesson", render: (r) => <div><div className="font-medium text-ink-900">{r.lesson}</div><div className="text-xs text-ink-500">{r.course} › {r.module}</div></div> },
        { key: "score", label: "Previous score", align: "right", render: (r) => <div><b className="text-red-700">{r.previousScore}%</b><div className="text-xs text-ink-500">pass {r.passPercent}%, attempt {r.attemptNo}</div></div> },
        { key: "attemptedAt", label: "Attempted", render: (r) => <span className="whitespace-nowrap text-xs">{day(r.attemptedAt)}</span> },
        { key: "requestedAt", label: "Requested", render: (r) => <div className="text-xs"><span className="whitespace-nowrap">{dt(r.requestedAt)}</span>{r.note && <p className="mt-0.5 max-w-52 text-ink-600">“{r.note}”</p>}</div> },
        { key: "status", label: "Decision", render: (r) => <div className="text-xs"><Status s={r.status} />{r.decidedAt && <div className="mt-0.5 text-ink-500">{r.decidedBy}, {day(r.decidedAt)}</div>}{r.remarks && <p className="mt-0.5 max-w-52 text-ink-600">{r.remarks}</p>}{r.result && <p className={`mt-0.5 font-semibold ${r.result.passed ? "text-emerald-700" : "text-red-700"}`}>Retake: {r.result.score}%</p>}</div> },
        ...(can.students ? [{ key: "act", label: "", render: (r) => r.status === "pending" && <div className="flex gap-1.5"><Btn size="sm" variant="primary" onClick={() => setAct({ r, decision: "approved" })}>Approve</Btn><Btn size="sm" onClick={() => setAct({ r, decision: "rejected" })}>Reject</Btn></div> }] : []),
      ]} />
      <Pagination page={page} limit={PAGE} total={list.data?.total} onPage={setPage} />
      <Decide key={act ? `${act.r.id}${act.decision}` : "x"} act={act} onClose={() => setAct(null)} onDone={list.reload} />
    </div>
  );
}
function Decide({ act, onClose, onDone }) {
  const [remarks, setRemarks] = useState("");
  const { run, busy, error } = useRun();
  if (!act) return null;
  const no = act.decision === "rejected";
  return (
    <Modal open onClose={onClose} title={no ? "Reject this retake?" : "Approve this retake?"} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant={no ? "danger" : "primary"} disabled={busy || (no && remarks.trim().length < 3)} onClick={async () => (await run(() => send(`/retakes/${act.r.id}/decision`, { decision: act.decision, remarks }))) && (onDone(), onClose())}>{no ? "Reject" : "Approve"}</Btn></>}>
      <div className="flex flex-col gap-3"><p>{act.r.student.name}, {act.r.lesson}, {act.r.previousScore}% in attempt {act.r.attemptNo}.</p><Field label={no ? "Remarks for the learner" : "Remarks for the learner (optional)"} hint="Sent by email and shown on the lesson page"><textarea autoFocus className={inputCls} rows={3} maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field><ErrorBanner>{error}</ErrorBanner></div>
    </Modal>
  );
}
