// ExamPanel — the lesson exam: rules, sitting it, result, and asking for a
// retake. Questions arrive without answers; the server marks the paper.
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../lib/icons.jsx";
import { clock, day, plural } from "../../lib/university.js";
import { ErrorNote, btnPrimary, btnSecondary, inputCls } from "../shop/ui.jsx";

export default function ExamPanel({ lesson, api, onChanged, onNext }) {
  const exam = lesson.exam;
  const [sheet, setSheet] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const top = useRef(null);
  if (!exam) return null;

  const run = async (fn) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const begin = () =>
    run(async () => {
      const s = await api.startExam(lesson.id);
      if (s.expired) {
        setResult(await api.attempt(s.attemptId));
        return onChanged?.();
      }
      setResult(null);
      setSheet(s);
      requestAnimationFrame(() => top.current?.scrollIntoView({ block: "start" }));
    });
  const finish = (answers) =>
    run(async () => {
      const r = await api.submitExam(lesson.id, sheet, answers);
      setSheet(null);
      setResult(r);
      await onChanged?.();
      requestAnimationFrame(() => top.current?.scrollIntoView({ block: "start" }));
    });

  return (
    <section ref={top} aria-label="Lesson exam" className="scroll-mt-24 rounded-xl border border-ink-100 bg-white p-5 sm:p-6">
      {sheet ? <Sitting sheet={sheet} api={api} busy={busy} error={error} onSubmit={finish} /> : result ? <Result r={result} lesson={lesson} preview={api.preview} onNext={onNext} onRetry={api.preview ? begin : null} onClose={() => setResult(null)} /> : <Start lesson={lesson} exam={exam} api={api} busy={busy} error={error} onBegin={begin} onChanged={onChanged} onNext={onNext} />}
    </section>
  );
}

function Facts({ exam }) {
  return (
    <p className="mt-1 text-sm text-ink-500">
      {plural(exam.questions, "question")} · {exam.durationMinutes ? `${exam.durationMinutes} minutes` : "no time limit"} · pass mark {exam.passPercent}%
    </p>
  );
}

function Start({ lesson, exam, api, busy, error, onBegin, onChanged, onNext }) {
  const last = exam.attempts[exam.attempts.length - 1];
  const head = {
    locked: ["Lock", "Lesson exam"], empty: ["ClipboardList", "Lesson exam"], available: ["ClipboardCheck", "Ready for the exam"], in_progress: ["Timer", "Exam in progress"], passed: ["CheckCircle2", `Exam passed with ${exam.bestScore}%`],
    failed: ["AlertCircle", `Not passed: ${last?.score}%`], retake_pending: ["Clock", "Retake requested"], retake_approved: ["ClipboardCheck", "Retake approved"], retake_rejected: ["AlertCircle", "Retake not approved"],
  }[exam.state];
  const text = {
    locked: `The exam opens when you have watched ${lesson.watchPercent}% of the video.`,
    empty: "This exam has no questions yet.",
    available: `You need ${exam.passPercent}% to pass. If you do not pass, a retake has to be approved by Ixitek.`,
    in_progress: "Your answers are saved. Continue where you stopped.",
    failed: `You need ${exam.passPercent}% to pass. Go through the lesson again, then ask for a retake.`,
    retake_pending: `Ixitek will review your request of ${day(exam.retake?.requestedAt)}. You will get an email.`,
    retake_approved: "You can sit the exam once more.",
    retake_rejected: "You can ask again after going through the lesson.",
  }[exam.state];
  return (
    <div>
      <h2 className="flex items-center gap-2 font-display text-lg font-bold text-ink-900">
        <Icon name={head[0]} className={`h-5 w-5 ${exam.state === "passed" ? "text-emerald-600" : ["failed", "retake_rejected"].includes(exam.state) ? "text-red-600" : "text-brand-600"}`} /> {head[1]}
      </h2>
      <Facts exam={exam} />
      {text && <p className="mt-3 max-w-prose text-sm text-ink-700">{text}</p>}
      {exam.retake?.remarks && ["retake_approved", "retake_rejected"].includes(exam.state) && <p className="mt-3 max-w-prose rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-700"><span className="font-semibold">Remarks from Ixitek:</span> {exam.retake.remarks}</p>}
      <ErrorNote className="mt-3">{error}</ErrorNote>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {["available", "in_progress", "retake_approved"].includes(exam.state) && <button type="button" className={btnPrimary} disabled={busy} onClick={onBegin}>{exam.state === "in_progress" ? "Continue the exam" : "Start the exam"}</button>}
        {exam.state === "passed" && onNext && <button type="button" className={btnPrimary} onClick={onNext}>Next lesson <Icon name="ArrowRight" className="h-4 w-4" /></button>}
      </div>
      {["failed", "retake_rejected"].includes(exam.state) && <RetakeForm lesson={lesson} api={api} onDone={onChanged} />}
      {exam.attempts.some((a) => a.status !== "in_progress") && (
        <table className="mt-5 w-full max-w-md text-left text-sm">
          <caption className="sr-only">Your attempts</caption>
          <thead className="text-xs text-ink-500"><tr><th className="py-1 font-semibold">Attempt</th><th className="py-1 font-semibold">Date</th><th className="py-1 text-right font-semibold">Score</th></tr></thead>
          <tbody>
            {exam.attempts.filter((a) => a.status !== "in_progress").map((a) => (
              <tr key={a.id} className="border-t border-ink-100"><td className="py-1.5">{a.attemptNo}</td><td className="py-1.5">{day(a.submittedAt)}</td><td className={`py-1.5 text-right font-semibold tabular-nums ${a.passed ? "text-emerald-700" : "text-red-700"}`}>{a.score}%</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function RetakeForm({ lesson, api, onDone }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.requestRetake(lesson.id, note);
      await onDone?.();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={send} className="mt-4 flex max-w-md flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-ink-600">Message to Ixitek (optional)</span>
        <textarea className={inputCls} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <ErrorNote>{error}</ErrorNote>
      <button className={`${btnPrimary} self-start`} disabled={busy}>Request a retake</button>
    </form>
  );
}

function Sitting({ sheet, api, busy, error, onSubmit }) {
  const [answers, setAnswers] = useState(sheet.answers || {});
  const [left, setLeft] = useState(sheet.remainingMs);
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(true);
  const deadline = useRef(sheet.remainingMs === null ? null : Date.now() + sheet.remainingMs);
  const latest = useRef(answers);
  const sent = useRef(false);
  useEffect(() => {
    latest.current = answers;
  }, [answers]);

  const submit = useCallback(() => {
    if (sent.current) return;
    sent.current = true;
    Promise.resolve(onSubmit(latest.current)).finally(() => {
      sent.current = false;
    });
  }, [onSubmit]);

  useEffect(() => {
    if (deadline.current === null) return;
    const t = setInterval(() => {
      const ms = deadline.current - Date.now();
      setLeft(Math.max(0, ms));
      if (ms <= 0) {
        clearInterval(t);
        submit();
      }
    }, 500);
    return () => clearInterval(t);
    // The timer belongs to this sheet; submit always sends the latest answers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every answer is saved shortly after it is chosen.
  useEffect(() => {
    if (answers === sheet.answers || !Object.keys(answers).length) return;
    setSaved(false);
    const t = setTimeout(() => api.saveAnswers(sheet.attempt, answers).then(() => setSaved(true)).catch(() => {}), 600);
    return () => clearTimeout(t);
  }, [answers, api, sheet]);

  const done = sheet.questions.filter((q) => answers[q.id] !== undefined).length;
  const open = sheet.questions.length - done;
  const pick = (id, i) => (setConfirm(false), setAnswers((a) => ({ ...a, [id]: i })));
  return (
    <div>
      <div className="sticky top-16 z-20 -mx-5 -mt-5 flex flex-wrap items-center justify-between gap-2 rounded-t-xl border-b border-ink-100 bg-white px-5 py-3 sm:-mx-6 sm:-mt-6 sm:px-6">
        <h2 className="font-display text-lg font-bold text-ink-900">Exam{sheet.attempt.attemptNo > 1 ? `, attempt ${sheet.attempt.attemptNo}` : ""}</h2>
        <div className="flex items-center gap-4 text-sm tabular-nums text-ink-600">
          <span>{done} of {sheet.questions.length} answered</span>
          {left !== null && <span role="timer" className={`flex items-center gap-1.5 font-semibold ${left < 60000 ? "text-red-700" : "text-ink-900"}`}><Icon name="Timer" className="h-4 w-4" /> {clock(left)}</span>}
        </div>
      </div>
      <ol className="mt-5 flex flex-col gap-7">
        {sheet.questions.map((q) => (
          <li key={q.id}>
            <fieldset>
              <legend className="max-w-prose font-semibold text-ink-900">{q.no}. {q.question}</legend>
              <div className="mt-3 flex max-w-prose flex-col gap-2">
                {q.options.map((o, i) => (
                  <label key={i} className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors ${answers[q.id] === i ? "border-brand-500 bg-brand-50 text-brand-950" : "border-ink-200 text-ink-700 hover:border-brand-300"}`}>
                    <input type="radio" name={`q${q.id}`} className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600" checked={answers[q.id] === i} onChange={() => pick(q.id, i)} />
                    <span>{o}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
      <ErrorNote className="mt-5">{error}</ErrorNote>
      <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-ink-100 pt-5">
        {confirm && open > 0 && <p role="alert" className="w-full text-sm font-semibold text-amber-800">{open === 1 ? "One question has no answer yet. It will count as wrong." : `${open} questions have no answer yet. They will count as wrong.`}</p>}
        <button type="button" className={btnPrimary} disabled={busy} onClick={() => (open > 0 && !confirm ? setConfirm(true) : submit())}>{confirm && open > 0 ? "Hand in anyway" : "Hand in"}</button>
        <span className="text-xs text-ink-500" aria-live="polite">{saved ? "Answers saved" : "Saving…"}</span>
      </div>
    </div>
  );
}

function Result({ r, lesson, preview, onNext, onRetry, onClose }) {
  const a = r.attempt;
  return (
    <div>
      <h2 className={`flex items-center gap-2 font-display text-xl font-bold ${a.passed ? "text-emerald-700" : "text-red-700"}`}>
        <Icon name={a.passed ? "CheckCircle2" : "AlertCircle"} className="h-6 w-6" /> {a.passed ? "Passed" : "Not passed"}: {a.score}%
      </h2>
      <p className="mt-1 text-sm text-ink-600">
        {a.correct} of {a.total} answers were right. The pass mark is {a.passPercent}%.{a.status === "expired" ? " The time ran out, so only the answers saved in time were marked." : ""}
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        {a.passed && (r.earned || []).map((x) => <a key={x.certificateNo} href={`/university/verify/${x.certificateNo}`} className={btnPrimary}><Icon name="Award" className="h-4 w-4" /> {r.earned.length > 1 ? x.title : "View your certificate"}</a>)}
        {a.passed && !r.courseCompleted && lesson.next && <button type="button" className={btnPrimary} onClick={onNext}>Next lesson <Icon name="ArrowRight" className="h-4 w-4" /></button>}
        {onRetry && <button type="button" className={btnSecondary} onClick={onRetry}>Try the preview again</button>}
        {!a.passed && !preview && <button type="button" className={btnPrimary} onClick={onClose}>Request a retake</button>}
      </div>
      {r.review && (
        <details className="mt-6" open={preview || undefined}>
          <summary className="cursor-pointer text-sm font-semibold text-brand-700">Your answers and explanations</summary>
          <ol className="mt-4 flex flex-col gap-5">
            {r.review.map((q) => (
              <li key={q.no} className="max-w-prose text-sm">
                <p className="font-semibold text-ink-900">{q.no}. {q.question}</p>
                <ul className="mt-2 flex flex-col gap-1">
                  {q.options.map((o, i) => (
                    <li key={i} className={`flex items-start gap-2 ${i === q.correct ? "font-semibold text-emerald-700" : i === q.chosen ? "text-red-700" : "text-ink-500"}`}>
                      <Icon name={i === q.correct ? "Check" : i === q.chosen ? "X" : "Minus"} className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{o}{i === q.chosen ? <span className="font-normal"> (your answer)</span> : null}</span>
                    </li>
                  ))}
                </ul>
                {q.explanation && <p className="mt-2 text-ink-600">{q.explanation}</p>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
