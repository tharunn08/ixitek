// Admin → Ixitek University → Settings
import { useState } from "react";
import { Icon } from "../../../lib/icons.jsx";
import { fileSize } from "../../../lib/university.js";
import { Btn, Card, ErrorBanner, Field, Notice, PageHeader, inputCls, useApi } from "../../../components/admin/kit/index.jsx";
import { A, Check, SaveButton, send, useCan, useForm, useRun } from "../../../components/admin/university/shared.jsx";

export default function Settings() {
  const s = useApi(`${A}/settings`);
  if (!s.data) return <><PageHeader icon="Settings2" title="University settings" /><ErrorBanner onRetry={s.reload}>{s.error}</ErrorBanner></>;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon="Settings2" title="University settings" />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]"><Form data={s.data.settings} reload={s.reload} /><System sys={s.data.system} /></div>
    </div>
  );
}

function Form({ data, reload }) {
  const can = useCan();
  const { f, setF, bind, dirty } = useForm(data, JSON.stringify(data));
  const { run, busy, error, fields } = useRun();
  const n = (k, label, hint, p = {}) => <Field label={label} hint={hint} error={fields[k]}><input type="number" className={inputCls} {...p} {...bind(k)} /></Field>;
  return (
    <Card title="Rules">
      <form onSubmit={async (e) => (e.preventDefault(), (await run(() => send("/settings", f, "PUT"))) && reload())}><fieldset disabled={!can.settings} className="flex flex-col gap-5">
        <Check checked={f.enrollment_open} onChange={(v) => setF({ ...f, enrollment_open: v })} label="Learners can enrol themselves" hint="Switch this off to pause new enrolments. Current learners continue." />
        <div className="grid gap-4 sm:grid-cols-2">
          {n("pass_percent", "Pass mark for new exams (%)", "Each exam can have its own", { min: 1, max: 100 })}
          {n("watch_percent", "Watch requirement for new lessons (%)", "Each lesson can have its own", { min: 1, max: 100 })}
          {n("max_sessions", "Devices playing at the same time", "Per learner. The newest one wins.", { min: 1, max: 5 })}
          <Field label="Fastest playback speed" error={fields.max_playback_rate}><select className={inputCls} {...bind("max_playback_rate")}>{[1, 1.25, 1.5, 1.75, 2].map((r) => <option key={r} value={r}>{r}×</option>)}</select></Field>
          {n("max_upload_mb", "Largest video file (MB)", "2048 = 2 GB", { min: 10, max: 20480 })}
          <Field label="Best video quality" hint="Higher needs more processing time and disk space" error={fields.max_video_height}><select className={inputCls} {...bind("max_video_height")}><option value="360">360p</option><option value="720">720p</option><option value="1080">1080p</option></select></Field>
        </div>
        <Field label="When published content changes" hint="The suggestion in every publish window. Learners who completed a course always stay on the version they completed."><select className={inputCls} {...bind("transition")}><option value="move">Move current learners to the new version (progress is kept)</option><option value="keep">Current learners finish the version they started</option></select></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Signatory on certificates" hint="Leave empty for no signature line"><input className={inputCls} maxLength={120} {...bind("certificate_signatory")} /></Field>
          <Field label="Signatory’s title"><input className={inputCls} maxLength={120} {...bind("certificate_signatory_title")} /></Field>
        </div>
        <ErrorBanner>{error}</ErrorBanner>
        {can.settings && <div><SaveButton busy={busy} dirty={dirty} error={error}>Save settings</SaveButton></div>}
      </fieldset></form>
    </Card>
  );
}

function System({ sys }) {
  const can = useCan();
  const { run, busy, error } = useRun();
  const [check, setCheck] = useState(null);
  const row = (ok, title, text) => <li key={title} className="flex items-start gap-2.5 py-2.5"><Icon name={ok ? "CheckCircle2" : "AlertTriangle"} className={`mt-0.5 h-4 w-4 shrink-0 ${ok ? "text-emerald-600" : "text-amber-600"}`} /><span><b className="text-ink-900">{title}</b><span className="block text-xs text-ink-600">{text}</span></span></li>;
  return (
    <div className="flex flex-col gap-5">
      <Card title="Video service">
        <ul className="-my-2.5 divide-y divide-ink-100 text-sm">
          {row(sys.processor.available, "Video processing", sys.processor.available ? `Ready (ffmpeg ${sys.processor.version}). ${sys.waiting ? `${sys.waiting} waiting.` : "Nothing waiting."}` : "ffmpeg was not found on the server. Reinstall the packages or set FFMPEG_PATH. Until then videos cannot be played.")}
          {row(sys.storagePersistent, "Private storage", sys.storagePersistent ? "Outside the public website folder." : "STORAGE_DIR is not set on the server. Videos could be lost at the next deployment. Set it to a folder outside the app.")}
          {row(sys.freeBytes === null || sys.freeBytes > 5 * 1024 ** 3, "Free disk space", sys.freeBytes === null ? "Not reported by this server." : `${fileSize(sys.freeBytes)} free. A video needs about twice its file size.`)}
          {row(sys.emailConfigured, "Emails", sys.emailConfigured ? "Certificates, enrolments and retake decisions are sent by email." : "No mailbox is set up, so learners do not get emails. Set one up in Finance → Emails.")}
          {row(true, "Encrypted streaming", "AES-128 encrypted HLS, links that expire after minutes, sign-in required, moving watermark with name and email.")}
          {row(false, "DRM and screen recording", "Not a DRM service (Widevine, FairPlay). That needs a contract with a DRM provider. No browser can fully prevent screen recording; the watermark shows who recorded it.")}
        </ul>
      </Card>
      {can.settings && (
        <Card title="Check stored videos">
          <p className="text-sm text-ink-600">Checks that the files of every video are really on the server, for example after a restore.</p>
          <div className="mt-3 flex flex-col gap-3"><div><Btn disabled={busy} onClick={async () => { const r = await run(() => send("/storage/check")); if (r) setCheck(r); }}>{busy ? "Checking…" : "Check now"}</Btn></div><ErrorBanner>{error}</ErrorBanner>
            {check && (check.problems.length ? <Notice tone="amber" icon="AlertTriangle"><ul className="flex flex-col gap-1.5">{check.problems.map((p, i) => <li key={i}><b>{p.title}, version {p.version}:</b> {p.problem}</li>)}</ul></Notice> : <Notice tone="green" icon="CheckCircle2">All {check.checked} video files are complete ({fileSize(check.bytes)}).</Notice>)}
          </div>
        </Card>
      )}
    </div>
  );
}
