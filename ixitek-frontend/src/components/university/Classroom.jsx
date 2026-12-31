// Classroom — course outline next to the current lesson. Used by learners and,
// with the preview API, by staff before anything is published.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../lib/icons.jsx";
import { API_BASE, apiDownload } from "../../lib/api.js";
import { clock, fileSize } from "../../lib/university.js";
import { ErrorNote, Skeleton, btnPrimary, btnSecondary } from "../shop/ui.jsx";
import VideoPlayer from "./VideoPlayer.jsx";
import ExamPanel from "./ExamPanel.jsx";
import RichText from "./RichText.jsx";

export function ProgressBar({ value, label = "Course progress", className = "" }) {
  return (
    <div className={className}>
      <div role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-ink-100">
        <div className={`h-full rounded-full ${value >= 100 ? "bg-emerald-600" : "bg-brand-600"}`} style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

function Outline({ course, current, linkTo }) {
  let n = 0;
  return (
    <nav aria-label="Course contents" className="flex flex-col">
      {course.modules.map((m) => (
        <div key={m.id} className="border-t border-ink-100 py-3 first:border-0 first:pt-0">
          <h3 className="px-2 pb-1.5 text-sm font-bold text-ink-900">{m.title}</h3>
          <ol className="flex flex-col gap-0.5">
            {m.lessons.map((l) => {
              n += 1;
              const active = l.id === current;
              const body = (
                <>
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${l.completed ? "bg-emerald-600 text-white" : active ? "bg-brand-600 text-white" : l.unlocked ? "bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200" : "bg-ink-100 text-ink-400"}`}>
                    {l.completed ? <Icon name="Check" className="h-3.5 w-3.5" /> : l.unlocked ? n : <Icon name="Lock" className="h-3 w-3" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm leading-snug">{l.title}</span>
                    <span className="block text-xs text-ink-400">{l.durationMs ? clock(l.durationMs) : "Video"}{l.hasExam ? " + exam" : ""}{l.draft ? " · draft" : ""}</span>
                  </span>
                </>
              );
              const cls = `flex items-start gap-2.5 rounded-lg px-2 py-2 ${active ? "bg-brand-50 font-semibold text-brand-900" : ""}`;
              return (
                <li key={l.id}>
                  {l.unlocked ? <Link to={linkTo(l.id)} aria-current={active ? "page" : undefined} className={`focus-ring ${cls} ${active ? "" : "text-ink-700 hover:bg-ink-50"}`}>{body}</Link> : <span className={`${cls} cursor-not-allowed text-ink-400`} title="Complete the previous lessons first">{body}</span>}
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </nav>
  );
}

export default function Classroom({ course, lessonId, api, linkTo, onCourseChanged, onGo }) {
  const [state, setState] = useState({ lesson: null, error: null, loading: true });
  const [contents, setContents] = useState(false);
  const load = useCallback(async () => {
    try {
      const lesson = await api.open(lessonId);
      setState({ lesson, error: null, loading: false });
    } catch (error) {
      setState({ lesson: null, error, loading: false });
    }
  }, [api, lessonId]);
  useEffect(() => {
    setState({ lesson: null, error: null, loading: true });
    setContents(false);
    load();
  }, [load]);

  const { lesson } = state;
  const refresh = useCallback(async () => {
    await load();
    await onCourseChanged?.();
  }, [load, onCourseChanged]);
  const start = useCallback((body) => api.play(lessonId, body), [api, lessonId]);
  const onProgress = useCallback(
    (r) => {
      setState((s) => (s.lesson ? { ...s, lesson: { ...s.lesson, watchedPercent: r.watchedPercent, videoCompleted: r.videoCompleted } } : s));
      if (r.justCompleted) refresh();
    },
    [refresh]
  );

  // The presentation belongs next to the video; other files go below the exam.
  const slides = (lesson?.resources || []).filter((r) => /\.pptx$/i.test(r.name) || (/\.pdf$/i.test(r.name) && /presentation|slides/i.test(`${r.title} ${r.name}`)));

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0">
        {state.loading && <Skeleton className="aspect-video" />}
        {state.error && (
          <div className="rounded-xl border border-ink-100 p-6">
            <ErrorNote>{state.error.message}</ErrorNote>
            {course.nextLessonId && course.nextLessonId !== lessonId && <Link to={linkTo(course.nextLessonId)} className={`${btnPrimary} mt-4`}>Go to your next lesson</Link>}
          </div>
        )}
        {lesson && (
          <article className="flex flex-col gap-6">
            <header>
              <p className="text-sm text-ink-500">{lesson.module}</p>
              <h1 className="mt-0.5 font-display text-2xl font-bold text-ink-900 text-balance">{lesson.title}</h1>
            </header>
            {lesson.hasVideo ? (
              <div>
                <VideoPlayer key={lesson.id} title={lesson.title} start={start} api={api} preview={api.preview} poster={lesson.poster ? `${API_BASE}${lesson.poster}` : undefined} resumeMs={lesson.positionMs} watchPercent={lesson.watchPercent} watchedPercent={lesson.watchedPercent} onProgress={onProgress} />
                {!api.preview && <WatchState lesson={lesson} />}
              </div>
            ) : (
              <div className="flex aspect-video items-center justify-center rounded-xl bg-ink-100 text-sm text-ink-500">This lesson has no processed video yet.</div>
            )}
            <LessonFiles title="Lesson presentation" items={slides} lesson={lesson} api={api} />
            <ExamPanel key={`exam-${lesson.id}`} lesson={lesson} api={api} onChanged={refresh} onNext={lesson.next ? () => onGo(lesson.next.id) : null} />
            <LessonFiles title="Downloads" items={lesson.resources.filter((r) => !slides.includes(r))} lesson={lesson} api={api} />
            {lesson.description && (
              <section aria-label="Lesson notes" className="max-w-prose">
                <h2 className="mb-2 font-display text-lg font-bold text-ink-900">Lesson notes</h2>
                <RichText text={lesson.description} />
              </section>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-100 pt-5">
              {lesson.previous ? <button type="button" className={btnSecondary} onClick={() => onGo(lesson.previous.id)}><Icon name="ArrowLeft" className="h-4 w-4" /> Previous lesson</button> : <span />}
              {lesson.next && (lesson.next.unlocked ? <button type="button" className={lesson.completed ? btnPrimary : btnSecondary} onClick={() => onGo(lesson.next.id)}>Next lesson <Icon name="ArrowRight" className="h-4 w-4" /></button> : <span className="flex items-center gap-1.5 text-sm text-ink-500"><Icon name="Lock" className="h-4 w-4" /> {lesson.hasExam ? "Pass the exam to open the next lesson" : "Watch the video to open the next lesson"}</span>)}
            </div>
          </article>
        )}
      </div>
      <aside className="order-first lg:order-none">
        <div className="rounded-xl border border-ink-100 p-4 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
          <button type="button" className="focus-ring flex w-full items-center justify-between gap-2 rounded text-left lg:pointer-events-none" onClick={() => setContents((v) => !v)} aria-expanded={contents}>
            <span className="font-display font-bold text-ink-900">{course.title}</span>
            <Icon name="ChevronDown" className={`h-5 w-5 shrink-0 text-ink-400 transition-transform lg:hidden ${contents ? "rotate-180" : ""}`} />
          </button>
          {!api.preview && (
            <div className="mt-3">
              <ProgressBar value={course.progress} />
              <p className="mt-1.5 text-xs text-ink-500">{course.lessonsCompleted} of {course.lessonsTotal} lessons completed</p>
            </div>
          )}
          <div className={`mt-4 ${contents ? "" : "hidden"} lg:block`}><Outline course={course} current={lessonId} linkTo={linkTo} /></div>
        </div>
      </aside>
    </div>
  );
}

function WatchState({ lesson }) {
  if (lesson.videoCompleted) return <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold text-emerald-700"><Icon name="CheckCircle2" className="h-4 w-4" /> Video completed</p>;
  return (
    <p className="mt-2 text-sm text-ink-600" aria-live="off">
      <span className="font-semibold tabular-nums text-ink-900">{Math.floor(lesson.watchedPercent)}%</span> watched. {lesson.hasExam ? `The exam opens at ${lesson.watchPercent}%.` : `The lesson is complete at ${lesson.watchPercent}%.`} Skipped parts do not count.
    </p>
  );
}

function LessonFiles({ title, items, lesson, api }) {
  const [error, setError] = useState("");
  const get = async (r) => {
    setError("");
    try {
      await apiDownload(api.resourcePath(lesson.id, r.id), r.name);
    } catch (err) {
      setError(err.message);
    }
  };
  if (!items.length) return null;
  return (
    <section aria-label={title}>
      <h2 className="mb-2 font-display text-lg font-bold text-ink-900">{title}</h2>
      <ErrorNote className="mb-2">{error}</ErrorNote>
      <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100">
        {items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span className="min-w-0"><span className="block truncate text-sm font-semibold text-ink-800">{r.title}</span><span className="block truncate text-xs text-ink-500">{r.name} · {fileSize(r.bytes)}</span></span>
            <span className="flex shrink-0 flex-wrap justify-end gap-2">
              {/\.pdf$/i.test(r.name) && <a href={`${API_BASE}${api.resourcePath(lesson.id, r.id)}?view=1`} target="_blank" rel="noreferrer" className={btnPrimary}><Icon name="Eye" className="h-4 w-4" /> Open</a>}
              <button type="button" className={btnSecondary} onClick={() => get(r)}><Icon name="Download" className="h-4 w-4" /> Download</button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
