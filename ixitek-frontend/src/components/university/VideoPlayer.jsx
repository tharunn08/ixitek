// VideoPlayer — protected lesson player.
//  • Encrypted HLS through short-lived links that are renewed while playing.
//  • Reports which parts were really played; the server decides what counts.
//  • A moving watermark with the learner's name and email, and best-effort
//    protection (no download button, no picture-in-picture). A browser cannot
//    fully prevent screen recording, and this player does not claim to.
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../lib/icons.jsx";
import { API_BASE } from "../../lib/api.js";
import { clock } from "../../lib/university.js";

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const LS = "ixitek_university_player_v1";
const prefs = {
  get() {
    try {
      return JSON.parse(localStorage.getItem(LS)) || {};
    } catch {
      return {};
    }
  },
  set(patch) {
    try {
      localStorage.setItem(LS, JSON.stringify({ ...prefs.get(), ...patch }));
    } catch {
      /* private mode */
    }
  },
};
const hasMediaSource = () => typeof window !== "undefined" && Boolean(window.ManagedMediaSource || window.MediaSource);

export default function VideoPlayer({ start, api, title, poster, resumeMs = 0, watchPercent = 0, watchedPercent = 0, onProgress, preview = false }) {
  const box = useRef(null);
  const video = useRef(null);
  const mark = useRef(null);
  const hls = useRef(null);
  const live = useRef(null); // current playback session
  const token = useRef("");
  const pending = useRef([]); // ranges played but not yet accepted by the server
  const open = useRef(null); // range being played right now
  const cb = useRef(onProgress);
  const [phase, setPhase] = useState("idle"); // idle | loading | ready | stopped
  const [notice, setNotice] = useState(null); // { text, action }
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [time, setTime] = useState(resumeMs);
  const [duration, setDuration] = useState(0);
  const [watched, setWatched] = useState([]);
  const [session, setSession] = useState(null);
  const [rate, setRate] = useState(1);
  const [volume, setVolume] = useState(() => prefs.get().volume ?? 1);
  const [caption, setCaption] = useState("");
  const [levels, setLevels] = useState([]);
  const [level, setLevel] = useState(-1);
  const [menu, setMenu] = useState(false);
  const [full, setFull] = useState(false);
  const [bar, setBar] = useState(true);
  const hideTimer = useRef(null);
  useEffect(() => {
    cb.current = onProgress;
  }, [onProgress]);

  // ── What was played ──
  const closeRange = useCallback(() => {
    const r = open.current;
    open.current = null;
    if (r && r[1] - r[0] > 200) pending.current.push(r);
  }, []);
  const onTime = () => {
    const v = video.current;
    if (!v) return;
    const t = Math.round(v.currentTime * 1000);
    setTime(t);
    if (v.paused || v.seeking) return;
    const r = open.current;
    // A jump is a new range: skipped parts are never reported.
    if (r && t >= r[1] && t - r[1] < 1500 * Math.max(1, v.playbackRate)) r[1] = t;
    else {
      closeRange();
      open.current = [t, t];
    }
  };
  const takeRanges = useCallback(() => {
    const r = open.current;
    if (r && r[1] - r[0] > 200) {
      pending.current.push([...r]);
      open.current = [r[1], r[1]];
    }
    const out = pending.current;
    pending.current = [];
    return out;
  }, []);

  const destroy = useCallback(() => {
    hls.current?.destroy();
    hls.current = null;
    const v = video.current;
    if (v) {
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
  }, []);

  const beat = useCallback(async () => {
    const s = live.current;
    const v = video.current;
    if (!s || !v || s.busy) return;
    s.busy = true;
    const ranges = takeRanges();
    try {
      const r = await api.heartbeat(s.sessionId, { ranges, positionMs: Math.round(v.currentTime * 1000), rate: v.playbackRate });
      if (r.token) token.current = r.token;
      if (r.watched) setWatched(r.watched);
      if (!r.preview) cb.current?.(r);
    } catch (err) {
      if (live.current !== s) return;
      if (err.status === 409 && err.code === "SESSION_ENDED") {
        live.current = null;
        v.pause();
        setPhase("stopped");
        setNotice({ text: err.message, action: err.details?.reason === "access_changed" ? null : "Continue here" });
      } else if (err.status === 401 || err.status === 403) {
        live.current = null;
        v.pause();
        setPhase("stopped");
        setNotice({ text: err.message, action: null });
      } else pending.current.unshift(...ranges); // offline: report again next time
    } finally {
      s.busy = false;
    }
  }, [api, takeRanges]);

  // ── Start ──
  const begin = useCallback(async () => {
    setNotice(null);
    setPhase("loading");
    destroy();
    let s;
    const native = !hasMediaSource() && video.current?.canPlayType("application/vnd.apple.mpegurl") !== "";
    try {
      s = await start({ native });
    } catch (err) {
      setPhase("stopped");
      setNotice({ text: err.message, action: err.status === 403 ? null : "Try again" });
      return;
    }
    const v = video.current;
    if (!v) return api.end(s.sessionId, {}).catch(() => {});
    live.current = { sessionId: s.sessionId, busy: false };
    token.current = s.token;
    setSession(s);
    setWatched(s.watched || []);
    setDuration(s.durationMs);
    const from = (s.positionMs || 0) / 1000;
    v.volume = prefs.get().volume ?? 1;
    const wanted = Math.min(prefs.get().rate || 1, s.maxRate || 2);
    const go = () => {
      v.playbackRate = wanted;
      setRate(wanted);
      setPhase("ready");
      v.play().catch(() => {});
    };
    if (hasMediaSource()) {
      let Hls;
      try {
        Hls = (await import("hls.js/light")).default;
      } catch {
        setPhase("stopped");
        return setNotice({ text: "The player could not be loaded. Check your connection.", action: "Try again" });
      }
      const h = new Hls({
        startPosition: from, maxBufferLength: 30, backBufferLength: 60, capLevelToPlayerSize: true,
        // Every request uses the newest link; an old one has expired.
        xhrSetup: (xhr, url) => {
          const fresh = url.replace(/\/stream\/[^/]+\//, `/stream/${token.current}/`);
          xhr.open("GET", fresh, true);
          xhr.withCredentials = true;
        },
      });
      hls.current = h;
      let recovered = 0;
      h.on(Hls.Events.MANIFEST_PARSED, (_e, d) => {
        setLevels(d.levels.map((l, i) => ({ i, name: `${Math.min(l.width, l.height)}p` })));
        go();
      });
      h.on(Hls.Events.ERROR, (_e, d) => {
        if (!d.fatal || hls.current !== h) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR && recovered++ < 2) return h.recoverMediaError();
        if (!live.current) return;
        v.pause();
        setPhase("stopped");
        setNotice({ text: d.type === Hls.ErrorTypes.NETWORK_ERROR ? "The video could not be loaded. Check your connection." : "The video stopped unexpectedly.", action: "Try again" });
      });
      h.attachMedia(v);
      h.loadSource(new URL(`${API_BASE}${s.src}`, window.location.origin).href);
    } else if (v.canPlayType("application/vnd.apple.mpegurl")) {
      v.src = `${API_BASE}${s.src}`;
      v.addEventListener("loadedmetadata", () => ((v.currentTime = from), go()), { once: true });
    } else {
      setPhase("stopped");
      setNotice({ text: "This browser cannot play protected videos. Use a current version of Chrome, Edge, Firefox or Safari.", action: null });
    }
  }, [api, destroy, start]);

  // Reports every few seconds, also while paused, so the link stays valid.
  useEffect(() => {
    if (phase !== "ready" || !session) return;
    const t = setInterval(beat, (session.heartbeatSeconds || 10) * 1000);
    return () => clearInterval(t);
  }, [phase, session, beat]);

  // Learning time is watching time: playback pauses when the page is hidden.
  useEffect(() => {
    const onHide = () => {
      if (document.hidden && video.current && !video.current.paused) {
        video.current.pause();
        beat();
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [beat]);

  useEffect(() => {
    const v = video.current;
    return () => {
      const s = live.current;
      if (s) {
        const body = { ranges: takeRanges(), positionMs: Math.round((v?.currentTime || 0) * 1000), rate: v?.playbackRate || 1 };
        api.end(s.sessionId, body).catch(() => {});
      }
      live.current = null;
      hls.current?.destroy();
      hls.current = null;
    };
  }, [api, takeRanges]);

  // ── Watermark: moves now and then, and playback stops if it is removed ──
  useEffect(() => {
    if (phase !== "ready") return;
    const move = () => {
      const el = mark.current;
      if (!el) return;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.15) return video.current?.pause();
      el.style.left = `${4 + Math.random() * 56}%`;
      el.style.top = `${8 + Math.random() * 70}%`;
    };
    move();
    const t = setInterval(move, 9000);
    return () => clearInterval(t);
  }, [phase]);

  // ── Controls ──
  const showBar = useCallback(() => {
    setBar(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => video.current && !video.current.paused && setBar(false), 2800);
  }, []);
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  const toggle = () => {
    const v = video.current;
    if (phase === "idle") return begin();
    if (!v || phase !== "ready") return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };
  const seek = (ms) => {
    const v = video.current;
    if (!v || phase !== "ready") return;
    closeRange();
    v.currentTime = Math.max(0, Math.min(duration - 200, ms)) / 1000;
    setTime(Math.round(v.currentTime * 1000));
    showBar();
  };
  const changeRate = (r) => {
    video.current.playbackRate = r;
    setRate(r);
    prefs.set({ rate: r });
  };
  const changeVolume = (n) => {
    if (video.current) {
      video.current.volume = n;
      video.current.muted = n === 0;
    }
    setVolume(n);
    prefs.set({ volume: n });
  };
  const changeLevel = (i) => {
    if (hls.current) hls.current.nextLevel = i;
    setLevel(i);
  };
  const changeCaption = useCallback((lang) => {
    setCaption(lang);
    for (const t of video.current?.textTracks || []) t.mode = t.language === lang ? "showing" : "hidden";
  }, []);
  // "hidden" loads the captions now, while their link is still valid.
  useEffect(() => {
    if (phase === "ready") for (const t of video.current?.textTracks || []) t.mode = "hidden";
  }, [phase, session]);
  const changeFull = async () => {
    const el = box.current;
    if (full) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return setFull(false);
    }
    // The whole box goes full screen, so the watermark stays on the video.
    // iPhones cannot do that; there the box simply fills the window.
    if (el.requestFullscreen) await el.requestFullscreen().catch(() => {});
    setFull(true);
  };
  useEffect(() => {
    const f = () => !document.fullscreenElement && setFull(false);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  const onKey = (e) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) && e.key !== "Escape") return;
    const k = e.key.toLowerCase();
    if (k === " " && e.target.tagName === "BUTTON") return;
    const act = { " ": toggle, k: toggle, arrowleft: () => seek(time - 10000), arrowright: () => seek(time + 10000), f: changeFull, m: () => changeVolume(volume ? 0 : 1), c: () => changeCaption(caption ? "" : session?.captions?.[0]?.language || ""), escape: () => full && changeFull() }[k];
    if (act) {
      e.preventDefault();
      act();
      showBar();
    }
  };

  const visible = bar || !playing || menu;
  const required = watchPercent > 0 && !preview;
  return (
    <div
      ref={box}
      tabIndex={0}
      role="group"
      aria-label={`Video: ${title}`}
      onKeyDown={onKey}
      onMouseMove={showBar}
      onTouchStart={showBar}
      onContextMenu={(e) => e.preventDefault()}
      className={`focus-ring group select-none overflow-hidden bg-black ${full ? "fixed inset-0 z-[100]" : "relative aspect-video w-full rounded-xl"}`}
    >
      <video
        ref={video}
        className="h-full w-full object-contain"
        playsInline
        disablePictureInPicture
        disableRemotePlayback
        controlsList="nodownload noremoteplayback noplaybackrate"
        crossOrigin="use-credentials"
        onClick={toggle}
        onTimeUpdate={onTime}
        onPlay={() => (setPlaying(true), showBar())}
        onPause={() => (setPlaying(false), closeRange(), setBar(true))}
        onEnded={() => (setPlaying(false), closeRange(), beat())}
        onSeeking={closeRange}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)}
        onRateChange={() => video.current && video.current.playbackRate > (session?.maxRate || 2) && changeRate(session?.maxRate || 2)}
      >
        {session?.captions?.map((c) => (
          <track key={`${session.sessionId}-${c.language}`} kind="subtitles" srcLang={c.language} label={c.label} src={`${API_BASE}/api/university/stream/${session.token}/captions/${c.language}.vtt`} default={false} onLoad={liftCaptions} />
        ))}
      </video>

      {session?.watermark && phase === "ready" && (
        <div ref={mark} aria-hidden="true" className="pointer-events-none absolute z-10 max-w-[60%] text-[11px] font-medium leading-tight text-white opacity-35 transition-[left,top] duration-1000 [text-shadow:0_1px_2px_rgba(0,0,0,.8)] sm:text-sm">
          {session.watermark.name}<br />{session.watermark.email}
        </div>
      )}

      {phase === "idle" && (
        <button type="button" onClick={begin} className="focus-ring absolute inset-0 flex flex-col items-center justify-center gap-4 bg-brand-950 bg-cover bg-center text-white" style={poster ? { backgroundImage: `linear-gradient(rgba(10,25,56,.45),rgba(10,25,56,.6)),url(${poster})` } : undefined}>
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-brand-600 transition-colors group-hover:bg-brand-500 sm:h-20 sm:w-20"><Icon name="Play" className="ml-1 h-8 w-8" fill="currentColor" /></span>
          <span className="text-sm font-semibold sm:text-base">{resumeMs > 3000 ? `Continue from ${clock(resumeMs)}` : "Play lesson"}</span>
        </button>
      )}
      {(phase === "loading" || (phase === "ready" && waiting)) && <div className="pointer-events-none absolute inset-0 flex items-center justify-center"><Icon name="Loader2" className="h-10 w-10 animate-spin text-white" aria-label="Loading" /></div>}
      {phase === "stopped" && notice && (
        <div role="alert" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-brand-950/95 px-6 text-center text-white">
          <p className="max-w-md text-sm sm:text-base">{notice.text}</p>
          {notice.action && <button type="button" onClick={begin} className="focus-ring rounded-lg bg-white px-4 py-2 text-sm font-semibold text-brand-900 hover:bg-brand-50">{notice.action}</button>}
        </div>
      )}

      {phase === "ready" && (
        <div className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/80 to-transparent px-3 pb-2 pt-10 text-white transition-opacity sm:px-4 ${visible ? "opacity-100" : "pointer-events-none opacity-0"}`}>
          <Timeline time={time} duration={duration} watched={required ? watched : []} onSeek={seek} />
          <div className="mt-1 flex items-center gap-1 sm:gap-2">
            <Ctl label={playing ? "Pause" : "Play"} icon={playing ? "Pause" : "Play"} onClick={toggle} />
            <Ctl label="Back 10 seconds" icon="RotateCcw" onClick={() => seek(time - 10000)} />
            <Ctl label={volume ? "Mute" : "Unmute"} icon={volume ? "Volume2" : "VolumeX"} onClick={() => changeVolume(volume ? 0 : 1)} />
            <input aria-label="Volume" type="range" min="0" max="1" step="0.05" value={volume} onChange={(e) => changeVolume(Number(e.target.value))} className="hidden w-20 accent-white sm:block" />
            <span className="ml-1 whitespace-nowrap text-xs tabular-nums sm:text-sm">{clock(time)} / {clock(duration)}</span>
            <span className="flex-1" />
            {session?.captions?.length > 0 && <Ctl label={caption ? "Turn captions off" : "Turn captions on"} icon="Captions" active={Boolean(caption)} onClick={() => changeCaption(caption ? "" : (session.captions.find((c) => c.isDefault) || session.captions[0]).language)} />}
            <div className="relative">
              <Ctl label="Settings" icon="Settings" active={menu} onClick={() => setMenu((m) => !m)} />
              {menu && (
                <div className="absolute bottom-full right-0 mb-2 flex w-48 flex-col gap-3 rounded-lg bg-ink-950/95 p-3 text-xs">
                  <Pick label="Speed" value={rate} onChange={(v) => changeRate(Number(v))} options={SPEEDS.filter((r) => r <= (session?.maxRate || 2)).map((r) => [r, `${r}×`])} />
                  {levels.length > 1 && <Pick label="Quality" value={level} onChange={(v) => changeLevel(Number(v))} options={[[-1, "Automatic"], ...levels.map((l) => [l.i, l.name])]} />}
                  {session?.captions?.length > 0 && <Pick label="Captions" value={caption} onChange={changeCaption} options={[["", "Off"], ...session.captions.map((c) => [c.language, c.label])]} />}
                </div>
              )}
            </div>
            <Ctl label={full ? "Exit full screen" : "Full screen"} icon={full ? "Minimize" : "Maximize"} onClick={changeFull} />
          </div>
        </div>
      )}
      <span className="sr-only" aria-live="polite">{required && phase === "ready" ? `${Math.floor(watchedPercent)}% watched` : ""}</span>
    </div>
  );
}

/** Keep captions above the control bar. */
function liftCaptions(e) {
  for (const cue of e.currentTarget.track?.cues || []) cue.line = -4;
}

function Ctl({ label, icon, onClick, active }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={`focus-ring flex h-10 w-9 items-center justify-center rounded-md hover:bg-white/15 sm:w-10 ${active ? "text-brand-300" : ""}`}>
      <Icon name={icon} className="h-5 w-5" />
    </button>
  );
}
function Pick({ label, value, onChange, options }) {
  return (
    <label className="flex items-center justify-between gap-2">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded border border-white/20 bg-ink-900 px-2 py-1 text-white">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}
/** Seek bar. The lighter stretches are the parts that already count as watched. */
function Timeline({ time, duration, watched, onSeek }) {
  const pct = (ms) => `${Math.min(100, (ms / Math.max(1, duration)) * 100)}%`;
  return (
    <div className="relative flex h-5 items-center">
      <div className="absolute inset-x-0 h-1.5 overflow-hidden rounded-full bg-white/25">
        {watched.map(([a, b]) => <span key={a} className="absolute inset-y-0 bg-white/45" style={{ left: pct(a), width: pct(b - a) }} />)}
        <span className="absolute inset-y-0 left-0 bg-brand-400" style={{ width: pct(time) }} />
      </div>
      <span className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-white shadow" style={{ left: pct(time) }} />
      <input type="range" aria-label="Position" aria-valuetext={clock(time)} min="0" max={duration || 1} step="1000" value={Math.min(time, duration)} onChange={(e) => onSeek(Number(e.target.value))} className="absolute inset-0 w-full cursor-pointer opacity-0" />
    </div>
  );
}
