// Public certificate check: by number, by link, or from the QR code.
import { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { Icon } from "../../lib/icons.jsx";
import { apiFetch, apiDownload, API_BASE } from "../../lib/api.js";
import { useDocumentTitle } from "../../lib/useDocumentTitle.js";
import { useAdminAuth } from "../../context/AdminAuthContext.jsx";
import { day } from "../../lib/university.js";
import { ErrorNote, Skeleton, btnPrimary, btnSecondary, inputCls } from "../../components/shop/ui.jsx";

const STATUS = {
  valid: ["CheckCircle2", "This certificate is genuine and valid", "text-emerald-700"],
  revoked: ["AlertCircle", "This certificate was revoked", "text-red-700"],
  replaced: ["Info", "This certificate was replaced by a newer one", "text-amber-800"],
};

export default function Verify() {
  useDocumentTitle("Check a certificate");
  const { no } = useParams();
  const navigate = useNavigate();
  const { session } = useAdminAuth();
  const [text, setText] = useState(no || "");
  const [state, setState] = useState({ cert: null, error: null, loading: Boolean(no) });
  const [mine, setMine] = useState(false);
  const [pdfError, setPdfError] = useState("");
  useEffect(() => {
    setText(no || "");
    if (!no) return setState({ cert: null, error: null, loading: false });
    let on = true;
    setState({ cert: null, error: null, loading: true });
    apiFetch(`/api/university/certificates/${encodeURIComponent(no)}`).then((d) => on && setState({ cert: d.certificate, error: null, loading: false })).catch((error) => on && setState({ cert: null, error, loading: false }));
    return () => {
      on = false;
    };
  }, [no]);
  // The holder can download the PDF.
  useEffect(() => {
    setMine(false);
    if (!session || !no) return;
    let on = true;
    apiFetch("/api/university/me").then(({ me }) => on && setMine(Boolean(me?.registered && me.enrollments.some((e) => e.earned.some((x) => x.certificateNo === no.toUpperCase()))))).catch(() => {});
    return () => {
      on = false;
    };
  }, [session, no]);
  const c = state.cert;
  const st = c && STATUS[c.status];
  return (
    <div className="container-page max-w-3xl py-10 sm:py-14">
      <h1 className="font-display text-3xl font-bold text-ink-900">{mine ? "Your certificate" : "Check a certificate"}</h1>
      {!mine && (
        <form onSubmit={(e) => (e.preventDefault(), text.trim() && navigate(`/university/verify/${encodeURIComponent(text.trim().toUpperCase())}`))} className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex flex-1 flex-col gap-1"><span className="text-sm font-semibold text-ink-700">Certificate number</span><input className={`${inputCls} py-2.5 font-mono uppercase`} value={text} onChange={(e) => setText(e.target.value)} placeholder="IXU-2026-XXXX-XXXX" autoComplete="off" spellCheck={false} /></label>
          <button className={btnPrimary}>Check</button>
        </form>
      )}
      {state.loading && <Skeleton className="mt-8 h-56" />}
      {state.error && <ErrorNote className="mt-8">{state.error.status === 404 ? "No Ixitek University certificate has this number. Check it for typing mistakes." : state.error.message}</ErrorNote>}
      {c && (
        <section aria-live="polite" className="mt-8 rounded-xl border border-ink-100 p-6 sm:p-8">
          <h2 className={`flex items-center gap-2 font-display text-lg font-bold ${st[2]}`}><Icon name={st[0]} className="h-6 w-6 shrink-0" /> {st[1]}</h2>
          <div className="mt-6 grid gap-8 sm:grid-cols-[1fr_auto]">
            <dl className="flex flex-col gap-4 text-sm">
              {[["Name", c.holder], c.award && ["Certified as", c.award], ["Course", c.course], ["Completed", day(c.completedAt)], ["Issued", day(c.issuedAt)], ["Certificate number", c.certificateNo], c.status !== "valid" && [c.status === "revoked" ? "Revoked" : "Replaced", day(c.statusChangedAt)]].filter(Boolean).map(([k, v]) => <div key={k}><dt className="text-ink-500">{k}</dt><dd className="mt-0.5 text-base font-semibold text-ink-900">{v}</dd></div>)}
            </dl>
            <img src={`${API_BASE}/api/university/certificates/${c.certificateNo}/qr.svg`} alt="QR code of this page" width="144" height="144" className="h-36 w-36" />
          </div>
          {c.status === "replaced" && c.replacedBy && <p className="mt-5 text-sm"><Link to={`/university/verify/${c.replacedBy}`} className="font-semibold text-brand-700 hover:underline">Open the current certificate {c.replacedBy}</Link></p>}
          {mine && (
            <div className="mt-6 flex flex-wrap gap-3 border-t border-ink-100 pt-5">
              <button type="button" className={btnPrimary} onClick={() => apiDownload(`/api/university/certificates/${c.certificateNo}/pdf`, `${c.certificateNo}.pdf`).catch((e) => setPdfError(e.message))}><Icon name="Download" className="h-4 w-4" /> Download PDF</button>
              <a href={`${API_BASE}/api/university/certificates/${c.certificateNo}/pdf?view=1`} target="_blank" rel="noreferrer" className={btnSecondary}><Icon name="Printer" className="h-4 w-4" /> Open to print</a>
              <ErrorNote>{pdfError}</ErrorNote>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
