import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { playSlice } from "./engine.js";
import { isHarmonic, pickTransitionTrigger, orderMixQueue } from "./automix.js";
import { renderMixtape } from "./mixtapeExport.js";
import { loadState, patchState, hydrateState } from "./persistence.js";
import { Visuals } from "./visuals.js";
import { Director, cueIndex } from "./director.js";
import { updateMix, lead } from "./mixState.js";
import { autoCues, mixPoints } from "./sections.js";
import { useAudioEngine } from "./hooks/useAudioEngine.js";
import { useKeyboardControls } from "./hooks/useKeyboardControls.js";
import LibraryPanel from "./components/LibraryPanel.jsx";
import DeckView from "./components/DeckView.jsx";
import MixerPanel from "./components/MixerPanel.jsx";
import SpotifyMixView from "./components/SpotifyMixView.jsx";
import BeatGridStrip from "./components/BeatGridStrip.jsx";
import HarmonicPanel from "./components/HarmonicPanel.jsx";
import SamplerPanel from "./components/SamplerPanel.jsx";
import UtilityRow from "./components/UtilityRow.jsx";
import ToastStack from "./components/ToastStack.jsx";
import { suggestTracks } from "./camelot.js";

const API = "/api";

const fmtSize = (bytes) => {
  if (!bytes) return "";
  if (bytes > 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

// Safe stand-in for a deck before the AudioContext exists. The deck pane is
// rendered immediately, so every method it can call must be present.
const EMPTY_DECK = {
  buffer: null,
  playing: false,
  duration: 0,
  rate: 1,
  bpm: 0,
  beats: [],
  loop: null,
  activeStem: null,
  keyLock: false,
  position: () => 0,
  seek() {},
  toggle() {},
  play() {},
  pause() {},
  setLoop() { return null; },
  clearLoop() {},
  beatJump() {},
  async setKeyLock() {},
  async setStem() {},
  setStemVolume() {},
  async loadStems() { return []; },
  engageHoldFx() {},
  releaseHoldFx() {},
};


async function api(path, opts) {
  const res = await fetch(API + path, opts);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
  return res.json();
}

// Poll a background job until it finishes; report intermediate status.
// Follow a background job until it finishes, reporting each status change.
// The server pushes changes over an event stream the moment they happen; if
// the stream can't be opened (or drops), fall back to polling.
function waitForJob(jobId, onStatus) {
  if (typeof EventSource === "undefined") return pollJob(jobId, onStatus);
  return new Promise((resolve, reject) => {
    const es = new EventSource(`${API}/jobs/${jobId}/events`);
    let settled = false;
    const finish = (fn, value) => { settled = true; es.close(); fn(value); };
    es.onmessage = (e) => {
      const job = JSON.parse(e.data);
      if (onStatus) onStatus(job);
      if (job.status === "done") finish(resolve, job.result);
      else if (job.status === "error") finish(reject, new Error(job.error || "Job failed"));
    };
    es.addEventListener("missing", () => finish(reject, new Error("Job not found")));
    // EventSource would reconnect forever on its own; poll instead.
    es.onerror = () => {
      if (settled) return;
      settled = true;
      es.close();
      pollJob(jobId, onStatus).then(resolve, reject);
    };
  });
}

async function pollJob(jobId, onStatus) {
  for (;;) {
    const job = await api(`/jobs/${jobId}`);
    if (onStatus) onStatus(job);
    if (job.status === "done") return job.result;
    if (job.status === "error") throw new Error(job.error || "Job failed");
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

export default function App() {
  const restoredRef = useRef(false);
  const wasOfflineRef = useRef(false);
  const canvasRef = useRef(null);
  const visualsRef = useRef(null);
  const urlInputRef = useRef(null);
  const latest = useRef(null);

  const [ready, setReady] = useState(false);
  const [tracks, setTracks] = useState([]);
  const [url, setUrl] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [cross, setCross] = useState(0);
  const [deckGains, setDeckGains] = useState([1, 1]);
  const [masterVol, setMasterVol] = useState(1);
  const [deckState, setDeckState] = useState(0);
  const [activeDeck, setActiveDeck] = useState(0);
  const [analyses, setAnalyses] = useState({});
  const [waves, setWaves] = useState({});
  const [cues, setCues] = useState([{}, {}]);
  const [sections, setSections] = useState([null, null]); // per deck, from /api/sections
  const [slices, setSlices] = useState([]);
  const [stemNames, setStemNames] = useState([[], []]);
  const [stemMix, setStemMix] = useState([{}, {}]);
  const [wheelKey, setWheelKey] = useState(null);
  const [separating, setSeparating] = useState([false, false]);
  const [autoMixing, setAutoMixing] = useState(false);
  const [autoMixTo, setAutoMixTo] = useState(null);
  const [mixProgress, setMixProgress] = useState(null);
  const [autoDj, setAutoDj] = useState(false);
  const [queuedTrack, setQueuedTrack] = useState(null);
  const queuedTrackRef = useRef(null);
  const [mixStyle, setMixStyle] = useState("auto");
  const [mixBars, setMixBars] = useState(8);
  const [viewMode, setViewMode] = useState("mix");
  const [countdownSec, setCountdownSec] = useState(null);
  const [recipes, setRecipes] = useState({});
  const [manualQueueIds, setManualQueueIds] = useState(null);
  const [removedQueueIds, setRemovedQueueIds] = useState(() => new Set());
  const [exportingMixtape, setExportingMixtape] = useState(null);
  const [enrichingId, setEnrichingId] = useState(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpCloseRef = useRef(null);
  const [showMixVisuals, setShowMixVisuals] = useState(false);
  const [activePad, setActivePad] = useState(null);
  const [activeFx, setActiveFx] = useState(null);
  const padFlashRef = useRef(null);
  const playedIdsRef = useRef(new Set());
  const failedPreloadIdsRef = useRef(new Set());
  const autoLoadingRef = useRef(false);
  const [midi, setMidi] = useState({ status: "off", inputs: [] });
  const [linked, setLinked] = useState(false);
  const [dual, setDual] = useState(false);
  const [eqs, setEqs] = useState([{ low: 0, mid: 0, high: 0 }, { low: 0, mid: 0, high: 0 }]);
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [recBlob, setRecBlob] = useState(null);
  const [exporting, setExporting] = useState("");
  const recBlobRef = useRef(null);
  const [visualOn, setVisualOn] = useState(false);
  const [visualBusy, setVisualBusy] = useState(false);
  const [visualAuto, setVisualAuto] = useState(false);
  const [visualCue, setVisualCue] = useState(null);
  const [videoRec, setVideoRec] = useState(false);
  const [videoTitle, setVideoTitle] = useState(() => loadState().videoTitle ?? true);
  const autoRef = useRef(false);
  const directorRef = useRef(new Director());
  const plansRef = useRef({});      // trackId -> plan, "pending" or "failed"
  const cueKeyRef = useRef("");     // which cue the hint is showing
  const wavesRef = useRef({});
  const videoRecRef = useRef(null); // { recorder, chunks }
  const [health, setHealth] = useState(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("title");
  const [focusMode, setFocusMode] = useState(false);
  const [mobileDeck, setMobileDeck] = useState(0);
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches);

  const {
    ctxRef, masterRef, decksRef, gainsRef, samplerRef, meterTapRef,
    recorderRef, automixRef, midiRef, initAudio, applyCross,
  } = useAudioEngine({
    onCross: (v) => setCross(v),
    onAutoMixInfo: ({ harmonic, targetBpm, to, canBeatmatch }) => {
      setAutoMixTo(to);
      if (!canBeatmatch) {
        setBusy("AutoMix: BPM gap too wide — crossfading without beatmatch");
      } else {
        setBusy(harmonic
          ? `AutoMix: harmonic, syncing to ${targetBpm.toFixed(1)} BPM`
          : `AutoMix: keys not compatible — syncing to ${targetBpm.toFixed(1)} BPM anyway`);
      }
    },
    onAutoMixDone: ({ to }) => {
      if (typeof to === "number") setActiveDeck(to);
      setAutoMixing(false);
      setAutoMixTo(null);
      setMixProgress(null);
      setBusy("");
      setDeckState((x) => x + 1);
    },
    onAutoMixEq: (idx, band, val) => setEqs((prev) => prev.map((e, j) => (j === idx ? { ...e, [band]: val } : e))),
    onAutoMixProgress: (p) => setMixProgress(p),
    onMidiAction: (action, value) => latest.current?.handleMidi(action, value),
    onMidiStatus: (s) => setMidi(s),
    onReady: () => setReady(true),
  });

  useEffect(() => {
    if (helpOpen) helpCloseRef.current?.focus();
  }, [helpOpen]);

  const refreshTracks = useCallback(async () => {
    try { setTracks(await api("/tracks")); } catch (e) { setError(String(e)); }
  }, []);

  // The library is read-only data; load it on mount so the app never shows an
  // empty collection while the backend already has tracks.
  useEffect(() => { refreshTracks(); }, [refreshTracks]);

  // Load saved A->B transition recipes on startup.
  useEffect(() => {
    api("/transitions")
      .then((res) => {
        const map = {};
        for (const r of res?.transitions || []) {
          map[`${r.from_id}->${r.to_id}`] = r;
        }
        setRecipes(map);
      })
      .catch(() => {});
  }, []);

  // Keep a lightweight backend health pill fresh; reload the library when it
  // comes back so a backend restart cannot leave stale track data on screen.
  useEffect(() => {
    let alive = true;
    const ping = () => api("/health")
      .then((h) => {
        if (!alive) return;
        setHealth(h);
        if (wasOfflineRef.current) {
          wasOfflineRef.current = false;
          refreshTracks();
        }
      })
      .catch(() => {
        if (!alive) return;
        setHealth(null);
        wasOfflineRef.current = true;
      });
    ping();
    const id = setInterval(ping, 15000);
    return () => { alive = false; clearInterval(id); };
  }, [refreshTracks]);

  useEffect(() => {
    let alive = true;
    hydrateState().finally(() => { if (alive) setSessionReady(true); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 820px)");
    const onChange = (e) => setNarrow(e.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);

  // The frame loop reads deck waveforms without re-rendering anything.
  useEffect(() => { wavesRef.current = waves; }, [waves]);

  // Fetch a track's visual plan once; the backend builds and saves it.
  const requestPlan = useCallback((trackId) => {
    if (!trackId || plansRef.current[trackId]) return;
    plansRef.current[trackId] = "pending";
    api(`/visualplan/${trackId}`)
      .then((plan) => { plansRef.current[trackId] = plan; })
      .catch(() => { plansRef.current[trackId] = "failed"; });
  }, []);

  // Runs before every visuals frame: publish the mix state the presets read,
  // then let the director follow the lead deck's plan. Until a plan arrives
  // (or if it can't be had) AUTO changes the visual every 16 bars instead.
  const onVisualFrame = useCallback((v) => {
    const crossed = updateMix({
      decks: decksRef.current, gains: gainsRef.current, waves: wavesRef.current,
    });
    const auto = autoRef.current;
    const trackId = lead.trackId;
    const stored = trackId ? plansRef.current[trackId] : null;
    const plan = auto && stored?.cues ? stored : null;
    const change = directorRef.current.update({ plan, trackId, pos: lead.pos });
    if (!auto) return;
    if (trackId && !stored) requestPlan(trackId);
    if (change) {
      if (!v.loadByName(change.preset, change.blend)) v.loadRandom(change.blend);
    } else if (!plan && crossed) {
      v.loadRandom(2.0);
    }
    const index = plan ? cueIndex(plan.cues, lead.pos) : -1;
    const key = index >= 0 ? `${trackId}:${index}` : "";
    if (key !== cueKeyRef.current) {
      cueKeyRef.current = key;
      const cue = index >= 0 ? plan.cues[index] : null;
      setVisualCue(cue ? { label: cue.label, preset: cue.preset, why: cue.why, source: cue.by || plan.source } : null);
    }
  }, [requestPlan]);

  // The canvas remounts when focus mode moves it above the decks.
  useEffect(() => {
    if (!visualOn || !canvasRef.current) return;
    let cancelled = false;
    stopVideoRec(); // the recording is tied to the canvas being replaced
    visualsRef.current?.destroy();
    const next = new Visuals(canvasRef.current);
    next.onFrame = onVisualFrame;
    visualsRef.current = next;
    next.init(ctxRef.current, masterRef.current)
      .then(() => { if (!cancelled) next.start(); })
      .catch(() => {});
    return () => { cancelled = true; next.destroy(); };
  }, [focusMode]);

  const handleMidi = (action, value) => {
    const decks = decksRef.current;
    if (!decks) return;
    if (action === "crossfader") { applyCross(value); return; }
    const m = action.match(/^deck([AB])\.(\w+)$/);
    if (!m) return;
    const idx = m[1] === "A" ? 0 : 1;
    const deck = decks[idx];
    const prop = m[2];
    if (prop === "gain") deck.setGain(value);
    else if (["low", "mid", "high"].includes(prop)) deck.setEQ(prop, value * 48 - 24);
    else if (prop === "play") deck.toggle();
    else if (prop === "cue") deck.seek(0);
    setDeckState((x) => x + 1);
  };

  useKeyboardControls({
    decksRef,
    activeDeck,
    setActiveDeck,
    setHelpOpen,
    setFocusMode,
    setCues,
    setDeckState,
    latestRef: latest,
    loadState,
    patchState,
  });

  const setRateFor = (index, rate) => {
    const decks = decksRef.current;
    if (!decks) return;
    if (linked) {
      decks.forEach((d) => d.buffer && d.setRate(rate));
    } else {
      decks[index].setRate(rate);
    }
    setDeckState((x) => x + 1);
  };

  const setEqFor = (index, band, value) => {
    const decks = decksRef.current;
    if (!decks) return;
    if (linked) {
      decks.forEach((d) => d.setEQ(band, value));
      setEqs((prev) => prev.map((e) => ({ ...e, [band]: value })));
    } else {
      decks[index].setEQ(band, value);
      setEqs((prev) => prev.map((e, i) => (i === index ? { ...e, [band]: value } : e)));
    }
  };

  const syncDeck = async (index) => {
    const decks = decksRef.current;
    if (!decks) return;
    const from = decks[index], to = decks[1 - index];
    if (!from.bpm || !to.buffer || !to.bpm) return;
    if (!to.keyLock) await to.setKeyLock(true);
    to.setRate(from.bpm / to.bpm);
    setDeckState((x) => x + 1);
    setBusy(`Deck ${index === 0 ? "B" : "A"} synced to ${from.bpm.toFixed(1)} BPM`);
    setTimeout(() => setBusy(""), 1500);
  };

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => {
      const rec = recorderRef.current;
      if (rec) setRecSecs(Math.floor((performance.now() - rec.startAt) / 1000));
    }, 500);
    return () => clearInterval(id);
  }, [recording]);

  const toggleRecord = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.recorder && rec.recorder.state === "recording") {
      rec.recorder.stop();
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setError("This browser cannot record audio (no MediaRecorder).");
      return;
    }
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus" : "audio/webm";
    const mr = new MediaRecorder(rec.dest.stream, { mimeType: mime });
    rec.chunks = [];
    mr.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
    mr.onstop = () => {
      const blob = new Blob(rec.chunks, { type: mime });
      recBlobRef.current = blob;
      setRecBlob(blob);
      setRecording(false);
      setRecSecs(0);
      setBusy("Mix recorded — choose WAV, MP3, or WebM below.");
      setTimeout(() => setBusy(""), 2500);
    };
    mr.start(1000);
    rec.recorder = mr;
    rec.startAt = performance.now();
    setRecording(true);
    setRecSecs(0);
  };

  const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadRecording = async (format) => {
    const blob = recBlobRef.current;
    if (!blob) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    if (format === "webm") {
      downloadBlob(blob, `youtubedj-${stamp}.webm`);
      return;
    }
    setExporting(format);
    setBusy(`Encoding ${format.toUpperCase()}…`);
    setError("");
    try {
      const { transcode } = await import("./export.js");
      const out = await transcode(blob, format);
      downloadBlob(out, `youtubedj-${stamp}.${format}`);
      setBusy(`Saved ${format.toUpperCase()}.`);
      setTimeout(() => setBusy(""), 2000);
    } catch (e) {
      setError(`Export failed: ${String(e)}`);
      setBusy("");
    }
    setExporting("");
  };

  const discardRecording = () => { recBlobRef.current = null; setRecBlob(null); };

  const fmtClock = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

  const toggleVisuals = async () => {
    if (!ready || !canvasRef.current) return;
    if (visualOn) {
      stopVideoRec();
      visualsRef.current?.stop();
      setVisualOn(false);
      return;
    }
    setVisualBusy(true);
    try {
      if (!visualsRef.current) visualsRef.current = new Visuals(canvasRef.current);
      visualsRef.current.onFrame = onVisualFrame;
      await visualsRef.current.init(ctxRef.current, masterRef.current);
      visualsRef.current.start();
      setVisualOn(true);
    } catch (e) {
      setError(`Visuals unavailable: ${String(e)}`);
    }
    setVisualBusy(false);
  };

  // Picking a visual by hand takes over from AUTO.
  const setAuto = (on) => {
    autoRef.current = on;
    setVisualAuto(on);
    if (!on) { cueKeyRef.current = ""; setVisualCue(null); }
  };

  const nextVisual = () => { setAuto(false); visualsRef.current?.loadRandom(2.0); };

  const signalVisual = () => { setAuto(false); visualsRef.current?.loadSignal(1.5); };

  const toggleVisualAuto = () => {
    const on = !autoRef.current;
    setAuto(on);
    // Ask for both decks' plans now, so a mix into the other deck has one ready.
    if (on) for (const d of decksRef.current || []) requestPlan(d?.trackId);
  };

  const fullscreenVisual = async () => {
    const canvas = canvasRef.current;
    if (!canvas?.requestFullscreen) return;
    try {
      await canvas.requestFullscreen();
      visualsRef.current?.resize();
    } catch (e) {
      setError(`Full screen unavailable: ${String(e)}`);
    }
  };

  // Back from full screen, the canvas shrinks again; match the renderer to it.
  useEffect(() => {
    const onChange = () => visualsRef.current?.resize();
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Record the visuals with the master mix as one 1080p video file. While
  // recording, the visuals render at 1920x1080 whatever their size on screen,
  // and each frame is copied onto a recording canvas with, optionally, the
  // playing track's title along the bottom.
  const VIDEO_W = 1920, VIDEO_H = 1080;

  const stopVideoRec = () => {
    const rec = videoRecRef.current;
    if (rec?.recorder.state === "recording") rec.recorder.stop();
  };

  const toggleVideoTitle = () => {
    setVideoTitle((on) => {
      patchState({ videoTitle: !on });
      if (videoRecRef.current) videoRecRef.current.title = !on;
      return !on;
    });
  };

  const drawVideoFrame = (rec, source) => {
    const g = rec.ctx;
    g.drawImage(source, 0, 0, VIDEO_W, VIDEO_H);
    if (!rec.title) return;
    const deck = lead.deck >= 0 ? decksRef.current?.[lead.deck] : null;
    const title = deck?.title;
    if (!title) return;
    const shade = g.createLinearGradient(0, VIDEO_H - 190, 0, VIDEO_H);
    shade.addColorStop(0, "rgba(3, 4, 10, 0)");
    shade.addColorStop(1, "rgba(3, 4, 10, 0.72)");
    g.fillStyle = shade;
    g.fillRect(0, VIDEO_H - 190, VIDEO_W, 190);
    g.textBaseline = "alphabetic";
    g.fillStyle = lead.deck === 0 ? "rgb(255, 45, 149)" : "rgb(0, 240, 255)";
    g.font = "700 26px ui-monospace, Consolas, monospace";
    g.fillText(`DECK ${lead.deck === 0 ? "A" : "B"}`, 72, VIDEO_H - 118);
    g.fillStyle = "#ffffff";
    g.font = "700 52px system-ui, Segoe UI, sans-serif";
    let text = title;
    while (text.length > 4 && g.measureText(text).width > VIDEO_W - 144) text = `${text.slice(0, -2).trimEnd()}…`;
    g.fillText(text, 72, VIDEO_H - 62);
  };

  const toggleVideoRec = () => {
    if (videoRecRef.current?.recorder.state === "recording") { stopVideoRec(); return; }
    const visuals = visualsRef.current;
    const out = document.createElement("canvas");
    if (!visuals || !out.captureStream || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record video from the visuals.");
      return;
    }
    out.width = VIDEO_W; out.height = VIDEO_H;
    const stream = out.captureStream(30);
    for (const track of recorderRef.current?.dest.stream.getAudioTracks() || []) stream.addTrack(track);
    const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      .find((m) => MediaRecorder.isTypeSupported(m)) || "";
    let recorder;
    try {
      recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 8_000_000 });
    } catch (e) {
      setError(`Video recording failed: ${String(e)}`);
      return;
    }
    const rec = { recorder, chunks: [], ctx: out.getContext("2d"), title: videoTitle };
    recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
    recorder.onstop = () => {
      // Stop only the canvas track; the audio tracks belong to the mix recorder.
      for (const t of stream.getVideoTracks()) t.stop();
      if (visualsRef.current) {
        visualsRef.current.afterRender = null;
        visualsRef.current.setFixedSize(null);
      }
      videoRecRef.current = null;
      setVideoRec(false);
      const blob = new Blob(rec.chunks, { type: mime || "video/webm" });
      if (blob.size) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        downloadBlob(blob, `mixintheroom-visuals-${stamp}.webm`);
      }
    };
    visuals.setFixedSize([VIDEO_W, VIDEO_H]);
    visuals.afterRender = (source) => drawVideoFrame(rec, source);
    recorder.start(1000);
    videoRecRef.current = rec;
    setVideoRec(true);
  };

  // Restore a previous session once audio and the library are ready.
  useEffect(() => {
    if (!ready || !tracks.length || !sessionReady || restoredRef.current) return;
    restoredRef.current = true;
    const s = loadState();
    if (s.cross != null) applyCross(s.cross, false);
    const known = new Set(tracks.map((t) => t.id));
    const saved = s.deckTracks || [];
    const cleaned = saved.map((id) => (id && known.has(id) ? id : null));
    if (cleaned.some((id, i) => id !== saved[i])) patchState({ deckTracks: cleaned });
    cleaned.forEach((id, i) => {
      if (!id) return;
      const t = tracks.find((x) => x.id === id);
      if (t) loadTrack(t, i, true);
    });
  }, [ready, tracks, sessionReady]);

  const loadTrack = async (track, deckIndex, restore = false, silent = false, autoPlay = false) => {
    if (!decksRef.current) {
      const audio = initAudio();
      if (audio.ctx.state === "suspended") {
        await audio.ctx.resume().catch(() => {});
      }
    }
    const deck = decksRef.current[deckIndex];
    if (!track.size) {
      if (!silent) setError(`No audio file for "${track.title || track.id}" (it was deleted or never downloaded). Re-download it from the library.`);
      return false;
    }
    if (!silent) setBusy(`${restore ? "Restoring" : "Loading"} ${track.title || track.id}…`);
    let ok = false;
    try {
      await deck.load(`${API}/audio/${track.id}`);
      deck.title = track.title || track.id;
      deck.trackId = track.id;
      deck.activeStem = null;
      deck.stems = null;
      deck.seek(0);
      ok = true;
      setSlices((prev) => (prev.length ? prev : deck.slice(8)));
      setStemNames((s) => s.map((x, i) => (i === deckIndex ? [] : x)));
      setStemMix((s) => s.map((x, i) => (i === deckIndex ? {} : x)));
      setDeckState((x) => x + 1);

      if (autoPlay) {
        decksRef.current[1 - deckIndex]?.pause();
        applyCross(deckIndex === 0 ? 0 : 1, false);
        deck.play();
        setActiveDeck(deckIndex);
        setDeckState((x) => x + 1);
        if (track.id) playedIdsRef.current.add(track.id);
        if (latest.current?.viewMode === "mix") {
          setAutoDj(true);
        }
      }

      const saved = loadState();
      const savedCues = (saved.cuesByTrack || {})[track.id] || {};
      setCues((prev) => prev.map((c, i) => (i === deckIndex ? savedCues : c)));

      // Persist deck assignments.
      const assigned = [...(loadState().deckTracks || [])];
      assigned[deckIndex] = track.id;
      patchState({ deckTracks: assigned });

      // POST is the only analyze route; the server answers from its cache when
      // the track was analyzed before. (A GET here 404'd silently, so decks
      // loaded with no BPM, key or beat grid until Analyze was clicked.)
      api(`/analyze/${track.id}`, { method: "POST" }).then((a) => {
        deck.setAnalysis(a);
        setAnalyses((s) => ({ ...s, [deckIndex]: a }));
        setTracks((ts) => ts.map((t) => t.id === track.id
          ? { ...t, bpm: a.bpm, key: a.key, camelot: a.camelot }
          : t));
        setDeckState((x) => x + 1);
      }).catch(() => {});
      api(`/waveform/${track.id}`).then((w) =>
        setWaves((s) => ({ ...s, [deckIndex]: w.waveform }))
      ).catch(() => {});

      // The song's parts: drawn on the waveform, and the hot cues of a track
      // that has none of its own yet. Saved cues are never replaced.
      setSections((s) => s.map((x, i) => (i === deckIndex ? null : x)));
      api(`/sections/${track.id}`).then(({ sections: parts }) => {
        if (deck.trackId !== track.id) return; // another track was loaded meanwhile
        setSections((s) => s.map((x, i) => (i === deckIndex ? parts : x)));
        if (!Object.keys(savedCues).length) {
          const fresh = autoCues(parts);
          setCues((prev) => prev.map((c, i) => (i === deckIndex && !Object.keys(c).length ? fresh : c)));
        }
      }).catch(() => {});

      // Restore an isolated stem if one was saved for this track.
      const savedStem = (saved.stems || {})[track.id];
      if (savedStem) {
        api(`/separate/${track.id}`, { method: "POST" }).then(async (job) => {
          const manifest = await waitForJob(job.id);
          const names = await deck.loadStems(manifest);
          if (names.includes(savedStem)) await deck.setStem(savedStem);
          setStemNames((s) => s.map((x, i) => (i === deckIndex ? names : x)));
          setStemMix((s) => s.map((x, i) => (i === deckIndex
            ? Object.fromEntries(names.map((n) => [n, n === savedStem ? 1 : 0]))
            : x)));
          setDeckState((x) => x + 1);
        }).catch(() => {});
      }
    } catch (e) { if (!silent) setError(String(e)); }
    if (!silent) setBusy("");
    return ok;
  };

  const downloadUrl = async (targetUrl) => {
    const trimmed = (targetUrl || "").trim();
    if (!trimmed) return;
    setBusy("Downloading from YouTube…"); setError("");
    try {
      await api("/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmed }),
      });
      setUrl("");
      setSearchResults([]);
      await refreshTracks();
    } catch (e) { setError(String(e)); }
    setBusy("");
  };

  const download = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (/^https?:\/\//i.test(trimmed)) {
      await downloadUrl(trimmed);
      return;
    }
    setSearching(true); setError("");
    try {
      const res = await api(`/search?q=${encodeURIComponent(trimmed)}&limit=5`);
      setSearchResults(res.results || []);
    } catch (e) { setError(String(e)); }
    setSearching(false);
  };

  const downloadLocal = async (t) => {
    if (!ready) return;
    setBusy("Saving local file…"); setError("");
    try {
      const res = await fetch(`/api/audio/${t.id}`);
      if (!res.ok) throw new Error(`Local file unavailable (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = t.file || `${t.id}.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      await refreshTracks();
    } catch (e) { setError(String(e)); }
    setBusy("");
  };

  const redownloadTrack = async (t) => {
    setBusy(`Re-downloading ${t.title || t.id}…`); setError("");
    try {
      await api(`/redownload/${t.id}`, { method: "POST" });
      await refreshTracks();
    } catch (e) { setError(String(e)); }
    setBusy("");
  };

  const analyzeDeck = (i) => {
    const deck = decksRef.current?.[i];
    const trackId = deck?.trackId;
    if (!trackId) return;
    api(`/analyze/${trackId}`, { method: "POST" }).then((a) => {
      deck.setAnalysis(a);
      setAnalyses((s) => ({ ...s, [i]: a }));
      setTracks((ts) => ts.map((t) => t.id === trackId
        ? { ...t, bpm: a.bpm, key: a.key, camelot: a.camelot }
        : t));
      setDeckState((x) => x + 1);
    }).catch((e) => setError(String(e)));
  };

  const separateDeck = async (i) => {
    const deck = decksRef.current?.[i];
    const trackId = deck?.trackId;
    if (!trackId) return;
    setSeparating((s) => s.map((x, j) => (j === i ? true : x)));
    setBusy("Queueing stem separation…");
    setError("");
    try {
      const job = await api(`/separate/${trackId}`, { method: "POST" });
      const manifest = await waitForJob(job.id, (j) => {
        setBusy(j.status === "running"
          ? "Separating stems (CPU) — this can take a few minutes…"
          : "Waiting for the separation worker…");
      });
      const names = await deck.loadStems(manifest);
      setStemNames((s) => s.map((x, j) => (j === i ? names : x)));
      setStemMix((s) => s.map((x, j) => (j === i
        ? Object.fromEntries(names.map((n) => [n, 1]))
        : x)));
      setDeckState((x) => x + 1);
    } catch (e) { setError(String(e)); }
    setSeparating((s) => s.map((x, j) => (j === i ? false : x)));
    setBusy("");
  };

  const makeSlices = (i) => {
    const deck = decksRef.current[i];
    setSlices(deck.slice(8));
    setDeckState((x) => x + 1);
  };

  const triggerPad = (index) => {
    if (!decksRef.current || !ctxRef.current) return;
    let targets = dual ? [0, 1] : [activeDeck];
    if (!dual && !decksRef.current[activeDeck]?._activeBuffer()) {
      const fallback = 1 - activeDeck;
      if (decksRef.current[fallback]?._activeBuffer()) targets = [fallback];
    }
    let fired = false;
    for (const i of targets) {
      const deck = decksRef.current[i];
      const buffer = deck?._activeBuffer();
      if (!buffer) continue;
      const len = deck.duration / 8;
      playSlice(ctxRef.current, samplerRef.current, buffer, index * len, len, deck.rate);
      fired = true;
    }
    if (fired) {
      setActivePad(index);
      clearTimeout(padFlashRef.current);
      padFlashRef.current = setTimeout(() => setActivePad(null), 140);
    }
  };

  const startAutoMix = async (explicitFrom = null) => {
    const decks = decksRef.current;
    if (!decks || !automixRef.current) return false;
    const from = typeof explicitFrom === "number"
      ? explicitFrom
      : (decks[activeDeck]?.playing ? activeDeck : (decks[1 - activeDeck]?.playing ? 1 - activeDeck : activeDeck));
    const to = 1 - from;
    if (decks[from]?.playing && !decks[to]?.buffer) {
      const cur = latest.current;
      const playable = (cur.tracks || []).filter((t) => t.size > 0);
      const leadTrack = playable.find((t) => t.id === decks[from].trackId) || null;
      const exclude = new Set(playedIdsRef.current);
      if (decks[from].trackId) exclude.add(decks[from].trackId);
      const nextTrack = orderMixQueue(playable, leadTrack, exclude, 1)[0];
      if (nextTrack) {
        autoLoadingRef.current = true;
        try {
          await loadTrack(nextTrack, to);
        } finally {
          autoLoadingRef.current = false;
        }
      }
    }
    const cur = latest.current;
    const fromId = decks[from]?.trackId;
    const toId = decks[to]?.trackId;
    const pairRecipe = fromId && toId ? cur.recipes?.[`${fromId}->${toId}`] : null;
    const ok = await automixRef.current.start(from, {
      bars: pairRecipe?.bars ?? cur.mixBars,
      style: pairRecipe?.style ?? cur.mixStyle,
      fromSections: cur.sections[from],
      toSections: cur.sections[to],
      cueIn: pairRecipe?.cue_in ?? null,
    });
    if (ok) {
      setAutoMixing(true);
      updateQueuedTrack(null);
    } else {
      setAutoMixing(false);
      setError("AutoMix needs a playing deck and a loaded other deck.");
    }
    return ok;
  };

  const connectMidi = async () => {
    await midiRef.current.init();
  };

  const removeTrack = async (id) => {
    try {
      await api(`/tracks/${id}`, { method: "DELETE" });
      const saved = loadState();
      const cuesByTrack = { ...(saved.cuesByTrack || {}) }; delete cuesByTrack[id];
      const stems = { ...(saved.stems || {}) }; delete stems[id];
      const deckTracks = (saved.deckTracks || []).map((x) => (x === id ? null : x));
      patchState({ cuesByTrack, stems, deckTracks });
      refreshTracks();
    } catch (e) { setError(String(e)); }
  };

  const setStemVolume = (deckIndex, name, value) => {
    const deck = decksRef.current?.[deckIndex];
    if (!deck) return;
    deck.setStemVolume(name, value);
    setStemMix((s) => s.map((m, i) => (i === deckIndex ? { ...m, [name]: value } : m)));
    setDeckState((x) => x + 1);
  };

  const setChannelGain = (i, value) => {
    decksRef.current?.[i]?.setGain(value);
    setDeckGains((gs) => gs.map((g, j) => (j === i ? value : g)));
  };

  const setMasterGain = (value) => {
    if (masterRef.current) masterRef.current.gain.value = value;
    setMasterVol(value);
  };

  const enrichTrack = async (id) => {
    setEnrichingId(id);
    setBusy("Looking up MusicBrainz…");
    setError("");
    try {
      const updated = await api(`/enrich/${id}`, { method: "POST" });
      setTracks((ts) => ts.map((t) => (t.id === id ? { ...t, ...updated } : t)));
      setBusy("Metadata updated from MusicBrainz.");
      setTimeout(() => setBusy((cur) => (cur === "Metadata updated from MusicBrainz." ? "" : cur)), 2000);
    } catch (e) {
      setError(String(e));
      setBusy("");
    } finally {
      setEnrichingId(null);
    }
  };

  // Rebuilt only when the loaded ids change, so memoized panels see a stable Set.
  const loadedKey = (decksRef.current || []).map((d) => d?.trackId || "").join(",");
  const loadedIds = useMemo(() => new Set(loadedKey.split(",").filter(Boolean)), [loadedKey]);
  const missingCount = tracks.filter((t) => !t.size).length;
  const utilityProps = {
    canvasRef, visualOn, visualBusy, ready,
    toggleVisuals, nextVisual, midi, connectMidi,
    signalVisual, visualAuto, toggleVisualAuto, visualCue,
    fullscreenVisual, videoRec, toggleVideoRec, videoTitle, toggleVideoTitle,
  };
  const keyA = analyses[0]?.camelot || null;
  const keyB = analyses[1]?.camelot || null;
  const harmonicMix = keyA && keyB ? isHarmonic(keyA, keyB) : null;
  const activeCamelot = analyses[activeDeck]?.camelot || null;
  const activeBpm = analyses[activeDeck]?.bpm || null;
  const targetKey = wheelKey || activeCamelot;
  const suggestions = useMemo(
    () => suggestTracks(tracks, { camelot: targetKey, bpm: activeBpm, exclude: loadedIds, limit: 6 }),
    [tracks, targetKey, activeBpm, deckState]
  );

  const visibleTracks = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const list = tracks.filter((t) => {
      if (!needle) return true;
      return (t.title || "").toLowerCase().includes(needle)
        || (t.uploader || "").toLowerCase().includes(needle)
        || (t.artist || "").toLowerCase().includes(needle);
    });
    const keyRank = (t) => {
      const code = t.camelot || "";
      const n = parseInt(code, 10);
      return [Number.isNaN(n) ? 99 : n, code.slice(-1) || "Z"];
    };
    return [...list].sort((a, b) => {
      if (sortBy === "bpm") return (a.bpm ?? 9999) - (b.bpm ?? 9999);
      if (sortBy === "key") {
        const [na, la] = keyRank(a);
        const [nb, lb] = keyRank(b);
        return na - nb || la.localeCompare(lb);
      }
      if (sortBy === "recent") return (b.created_at || "").localeCompare(a.created_at || "");
      return (a.title || "").localeCompare(b.title || "");
    });
  }, [tracks, search, sortBy]);

  // Handlers reach the latest state through this ref, so the handler objects
  // below are created once and stay referentially stable. That lets the
  // memoized decks and panels skip crossfader moves, AutoMix's 20 Hz fader
  // updates and health pings.
  const playTrackNow = (track) => loadTrack(track, 0, false, false, true);

  latest.current = {
    analyzeDeck, syncDeck, setRateFor, setEqFor, separateDeck, setStemVolume, stemNames,
    loadTrack, playTrackNow, downloadLocal, redownloadTrack, enrichTrack, removeTrack, download, downloadUrl,
    handleMidi, startAutoMix, triggerPad, cues, activeDeck, viewMode, tracks, sections, analyses, autoMixing, mixStyle, mixBars,
  };

  useEffect(() => {
    failedPreloadIdsRef.current.clear();
  }, [tracks]);

  const pickNextAutoTrack = useCallback((leadId) => {
    const cur = latest.current;
    const allTracks = (cur.tracks || []).filter((t) => t.size > 0 && !failedPreloadIdsRef.current.has(t.id));
    if (allTracks.length < 2) return null;
    const loaded = new Set((decksRef.current || []).map((d) => d?.trackId).filter(Boolean));
    const exclude = new Set(loaded);
    for (const id of playedIdsRef.current) exclude.add(id);
    for (const id of cur.removedQueueIds || []) exclude.add(id);
    const queuedFirst = (cur.effectiveQueue || []).find((t) => t.size > 0 && !exclude.has(t.id) && !failedPreloadIdsRef.current.has(t.id));
    if (queuedFirst) return queuedFirst;
    const current = allTracks.find((t) => t.id === leadId) || null;
    let picked = orderMixQueue(allTracks, current, exclude, 1)[0];
    if (!picked) {
      playedIdsRef.current = new Set(leadId ? [leadId] : []);
      const freshExclude = new Set(loaded);
      picked = orderMixQueue(allTracks, current, freshExclude, 1)[0];
    }
    return picked || null;
  }, []);

  const updateQueuedTrack = useCallback((track) => {
    queuedTrackRef.current = track;
    setQueuedTrack((prev) => (prev?.id === track?.id ? prev : track));
  }, []);

  const skipAutoQueue = useCallback(async () => {
    const cur = latest.current;
    const decks = decksRef.current;
    if (!decks || !ready || autoLoadingRef.current || cur.autoMixing || automixRef.current?.active) return;
    const playing = [0, 1].filter((i) => decks[i]?.playing);
    const li = playing.length === 1 ? playing[0] : activeDeck;
    const ni = 1 - li;
    const leadDeck = decks[li];
    const nextDeck = decks[ni];
    if (!leadDeck?.buffer) return;
    if (nextDeck?.trackId) playedIdsRef.current.add(nextDeck.trackId);
    if (queuedTrackRef.current?.id) playedIdsRef.current.add(queuedTrackRef.current.id);
    const nextTrack = pickNextAutoTrack(leadDeck.trackId);
    if (!nextTrack) {
      updateQueuedTrack(null);
      return;
    }
    autoLoadingRef.current = true;
    try {
      await cur.loadTrack(nextTrack, ni);
      updateQueuedTrack(nextTrack);
    } finally {
      autoLoadingRef.current = false;
    }
  }, [ready, activeDeck, pickNextAutoTrack, updateQueuedTrack]);

  const promoteToNext = useCallback(async (track) => {
    if (!track) return;
    const decks = decksRef.current;
    if (!decks || autoLoadingRef.current || latest.current.autoMixing || automixRef.current?.active) return;
    const playing = [0, 1].filter((i) => decks[i]?.playing);
    const li = playing.length === 1 ? playing[0] : activeDeck;
    const ni = 1 - li;
    autoLoadingRef.current = true;
    try {
      await latest.current.loadTrack(track, ni);
      updateQueuedTrack(track);
    } finally {
      autoLoadingRef.current = false;
    }
  }, [activeDeck, updateQueuedTrack]);

  const startSpotifyMix = async () => {
    const audio = initAudio();
    if (audio.ctx.state === "suspended") {
      await audio.ctx.resume().catch(() => {});
    }
    setAutoDj(true);
    const playable = (latest.current.tracks || []).filter((t) => t.size > 0);
    if (!playable.length) {
      setError("No playable tracks in library. Download a YouTube track first.");
      return;
    }
    const decks = audio.decks;
    const playing = [0, 1].filter((i) => decks[i]?.playing);
    if (playing.length === 0) {
      let leadTrack = playable.find((t) => t.id === decks[0]?.trackId) || playable[0];
      if (!decks[0]?.buffer) {
        await loadTrack(leadTrack, 0);
      }
      applyCross(0, false);
      decks[0].play();
      setActiveDeck(0);
      setDeckState((x) => x + 1);
      if (decks[0].trackId) playedIdsRef.current.add(decks[0].trackId);
      leadTrack = playable.find((t) => t.id === decks[0].trackId) || leadTrack;
      if (!decks[1]?.buffer || decks[1].trackId === decks[0].trackId) {
        const nextTrack = orderMixQueue(playable, leadTrack, playedIdsRef.current, 1)[0];
        if (nextTrack) {
          autoLoadingRef.current = true;
          try {
            await loadTrack(nextTrack, 1, false, true);
            updateQueuedTrack(nextTrack);
          } finally {
            autoLoadingRef.current = false;
          }
        }
      } else {
        const existing = playable.find((t) => t.id === decks[1].trackId) || { id: decks[1].trackId, title: decks[1].title };
        updateQueuedTrack(existing);
      }
    } else if (playing.length === 1) {
      const li = playing[0];
      const ni = 1 - li;
      if (decks[li].trackId) playedIdsRef.current.add(decks[li].trackId);
      if (!decks[ni]?.buffer) {
        const leadTrack = playable.find((t) => t.id === decks[li].trackId) || null;
        const nextTrack = orderMixQueue(playable, leadTrack, playedIdsRef.current, 1)[0];
        if (nextTrack) {
          autoLoadingRef.current = true;
          try {
            await loadTrack(nextTrack, ni, false, true);
            updateQueuedTrack(nextTrack);
          } finally {
            autoLoadingRef.current = false;
          }
        }
      }
    }
  };

  useEffect(() => {
    if (!ready || !autoDj) {
      updateQueuedTrack(null);
      return;
    }

    const id = setInterval(async () => {
      const cur = latest.current;
      const decks = decksRef.current;
      if (!decks || cur.autoMixing || automixRef.current?.active) return;
      const playing = [0, 1].filter((i) => decks[i]?.playing);
      if (playing.length !== 1) return;
      const li = playing[0];
      const ni = 1 - li;
      const leadDeck = decks[li];
      const nextDeck = decks[ni];
      if (leadDeck.trackId) playedIdsRef.current.add(leadDeck.trackId);

      const needsPreload = !nextDeck?.buffer
        || (!nextDeck.playing && (nextDeck.trackId === leadDeck.trackId || playedIdsRef.current.has(nextDeck.trackId)));
      if (needsPreload && !autoLoadingRef.current) {
        const nextTrack = pickNextAutoTrack(leadDeck.trackId);
        if (nextTrack) {
          if (nextTrack.id === nextDeck?.trackId && nextDeck?.buffer) {
            playedIdsRef.current.delete(nextTrack.id);
            updateQueuedTrack(nextTrack);
            return;
          }
          autoLoadingRef.current = true;
          try {
            const ok = await cur.loadTrack(nextTrack, ni, false, true);
            if (ok) {
              playedIdsRef.current.delete(nextTrack.id);
              updateQueuedTrack(nextTrack);
            } else {
              failedPreloadIdsRef.current.add(nextTrack.id);
              updateQueuedTrack(null);
            }
          } finally {
            autoLoadingRef.current = false;
          }
        } else {
          updateQueuedTrack(null);
        }
        return;
      }

      if (nextDeck?.buffer && !nextDeck.playing && !autoLoadingRef.current) {
        const nextObj = (cur.tracks || []).find((t) => t.id === nextDeck.trackId)
          || (nextDeck.trackId ? { id: nextDeck.trackId, title: nextDeck.title } : null);
        updateQueuedTrack(nextObj);
        const pairRecipe = leadDeck?.trackId && nextDeck?.trackId
          ? cur.recipes?.[`${leadDeck.trackId}->${nextDeck.trackId}`]
          : null;
        const triggerAt = pickTransitionTrigger(
          leadDeck, cur.sections[li], pairRecipe?.bars ?? cur.mixBars, pairRecipe?.cue_out ?? null
        );
        if (triggerAt != null && leadDeck.position() >= triggerAt) {
          updateQueuedTrack(null);
          await cur.startAutoMix(li);
        }
      }
    }, 500);
    return () => clearInterval(id);
  }, [ready, autoDj, pickNextAutoTrack, updateQueuedTrack]);
  const stable = useMemo(() => {
    const call = (name) => (...args) => latest.current[name](...args);
    return {
      loadTrack: call("loadTrack"),
      playTrackNow: call("playTrackNow"),
      downloadLocal: call("downloadLocal"),
      redownloadTrack: call("redownloadTrack"),
      enrichTrack: call("enrichTrack"),
      removeTrack: call("removeTrack"),
      download: call("download"),
      downloadUrl: call("downloadUrl"),
    };
  }, []);
  const deckHandlers = useMemo(() => [0, 1].map((i) => ({
    onActivate: () => setActiveDeck(i),
    onAnalyze: () => latest.current.analyzeDeck(i),
    onSync: (idx) => latest.current.syncDeck(idx),
    onRate: (rate) => latest.current.setRateFor(i, rate),
    onEq: (band, value) => latest.current.setEqFor(i, band, value),
    onSeparate: (idx) => latest.current.separateDeck(idx),
    onStemVolume: (name, value) => latest.current.setStemVolume(i, name, value),
    setHotCues: (c) => {
      setCues((s) => s.map((x, j) => (j === i ? c : x)));
      const id = decksRef.current?.[i]?.trackId;
      if (id) patchState({ cuesByTrack: { ...loadState().cuesByTrack, [id]: c } });
    },
    onStem: (name) => {
      const id = decksRef.current?.[i]?.trackId;
      if (id) patchState({ stems: { ...loadState().stems, [id]: name } });
      const names = latest.current.stemNames[i];
      setStemMix((prev) => prev.map((m, j) => {
        if (j !== i) return m;
        const next = {};
        for (const s of names) next[s] = !name || s === name ? 1 : 0;
        return next;
      }));
      setDeckState((x) => x + 1);
    },
  })), []);

  // Where to bring the waiting deck in over the playing one: its key fit,
  // when the playing track's outro starts, and when to press play so the
  // waiting track's first drop lands there. Marked on the playing waveform.
  // Which decks are playing, however they were started (buttons, MIDI,
  // AutoMix). Checked twice a second; only a change re-renders.
  const [playingKey, setPlayingKey] = useState("");
  useEffect(() => {
    const id = setInterval(() => {
      const decks = decksRef.current;
      const key = (decks || []).map((d) => (d?.playing ? 1 : 0)).join("");
      setPlayingKey((k) => (k === key ? k : key));
      const cur = latest.current;
      if (!decks || !cur || cur.autoMixing || automixRef.current?.active) {
        setCountdownSec((prev) => (prev === null ? prev : null));
        return;
      }
      const playing = [0, 1].filter((i) => decks[i]?.playing);
      if (playing.length !== 1) {
        setCountdownSec((prev) => (prev === null ? prev : null));
        return;
      }
      const li = playing[0];
      const ni = 1 - li;
      const leadDeck = decks[li];
      const nextDeck = decks[ni];
      const pairRecipe = leadDeck?.trackId && nextDeck?.trackId
        ? cur.recipes?.[`${leadDeck.trackId}->${nextDeck.trackId}`]
        : null;
      const triggerAt = pickTransitionTrigger(
        leadDeck, cur.sections[li], pairRecipe?.bars ?? cur.mixBars, pairRecipe?.cue_out ?? null
      );
      const nextSec = triggerAt != null ? Math.max(0, Math.round(triggerAt - leadDeck.position())) : null;
      setCountdownSec((prev) => (prev === nextSec ? prev : nextSec));
    }, 500);
    return () => clearInterval(id);
  }, []);

  const mixHints = useMemo(() => {
    const decks = decksRef.current;
    const none = [null, null];
    if (!decks) return { hints: none, marks: none };
    const playing = [0, 1].filter((i) => decks[i]?.playing);
    if (playing.length !== 1) return { hints: none, marks: none };
    const li = playing[0], ni = 1 - li;
    const L = decks[li], N = decks[ni];
    if (!N?.buffer || !sections[li]) return { hints: none, marks: none };
    const p = mixPoints({
      lead: { sections: sections[li], pos: L.position(), rate: L.rate, camelot: analyses[li]?.camelot },
      next: { sections: sections[ni], rate: N.rate, camelot: analyses[ni]?.camelot },
    });
    const name = ni === 0 ? "A" : "B";
    const marks = [];
    if (p.blendAt != null) marks.push({ at: p.blendAt, tag: `${name} IN`, color: "rgb(120, 245, 255)" });
    if (p.dropAt != null) marks.push({ at: p.dropAt, tag: `${name} DROP`, color: "rgb(255, 45, 149)" });
    if (p.blendAt == null && p.dropAt == null && !p.keys) return { hints: none, marks: none };
    const hints = [null, null], allMarks = [null, null];
    hints[ni] = { ...p, leadName: li === 0 ? "A" : "B" };
    allMarks[li] = marks;
    return { hints, marks: allMarks };
  }, [deckState, playingKey, sections, analyses]);

  const liveDecks = decksRef.current;
  const leadIndex = liveDecks?.[0]?.playing && !liveDecks?.[1]?.playing
    ? 0
    : liveDecks?.[1]?.playing && !liveDecks?.[0]?.playing
      ? 1
      : autoMixTo != null
        ? 1 - autoMixTo
        : liveDecks?.[activeDeck]?.buffer
          ? activeDeck
          : liveDecks?.[0]?.buffer
            ? 0
            : liveDecks?.[1]?.buffer
              ? 1
              : activeDeck;
  const nextIndex = 1 - leadIndex;
  const leadDeck = liveDecks?.[leadIndex] || EMPTY_DECK;
  const nextDeck = liveDecks?.[nextIndex] || EMPTY_DECK;
  const playableCount = useMemo(() => tracks.filter((t) => t.size > 0).length, [tracks]);
  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === leadDeck?.trackId) || null,
    [tracks, leadDeck?.trackId]
  );
  const resolvedQueuedTrack = queuedTrack
    || (nextDeck?.trackId
      ? tracks.find((t) => t.id === nextDeck.trackId) || { id: nextDeck.trackId, title: nextDeck.title }
      : null);
  const effectiveQueue = useMemo(() => {
    const exclude = new Set(playedIdsRef.current);
    for (const id of removedQueueIds) exclude.add(id);
    if (leadDeck?.trackId) exclude.add(leadDeck.trackId);
    if (resolvedQueuedTrack?.id) exclude.add(resolvedQueuedTrack.id);
    if (nextDeck?.trackId) exclude.add(nextDeck.trackId);

    const playableById = new Map(tracks.filter((t) => t.size > 0).map((t) => [t.id, t]));
    const ordered = [];
    const seen = new Set(exclude);
    if (Array.isArray(manualQueueIds)) {
      for (const id of manualQueueIds) {
        if (seen.has(id)) continue;
        const t = playableById.get(id);
        if (t) {
          ordered.push(t);
          seen.add(id);
        }
      }
    }
    const autoRemainder = orderMixQueue(tracks, currentTrack, seen, 6);
    for (const t of autoRemainder) {
      if (!seen.has(t.id)) {
        ordered.push(t);
        seen.add(t.id);
      }
    }
    return ordered.slice(0, 6);
  }, [tracks, currentTrack, leadDeck?.trackId, nextDeck?.trackId, resolvedQueuedTrack?.id, manualQueueIds, removedQueueIds, deckState, playingKey]);

  const activeRecipeKey = leadDeck?.trackId && (resolvedQueuedTrack?.id || nextDeck?.trackId)
    ? `${leadDeck.trackId}->${resolvedQueuedTrack?.id || nextDeck?.trackId}`
    : null;
  const recipeSaved = Boolean(activeRecipeKey && recipes[activeRecipeKey]);

  const saveRecipe = useCallback(async () => {
    const fromId = leadDeck?.trackId;
    const toId = resolvedQueuedTrack?.id || nextDeck?.trackId;
    if (!fromId || !toId) return;
    try {
      const saved = await api(`/transitions/${encodeURIComponent(fromId)}/${encodeURIComponent(toId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ style: mixStyle, bars: mixBars }),
      });
      setRecipes((prev) => ({ ...prev, [`${saved.from_id}->${saved.to_id}`]: saved }));
      setBusy("Transition recipe saved.");
      setTimeout(() => setBusy(""), 1800);
    } catch (e) { setError(String(e)); }
  }, [leadDeck?.trackId, resolvedQueuedTrack?.id, nextDeck?.trackId, mixStyle, mixBars]);

  const deleteRecipe = useCallback(async () => {
    const fromId = leadDeck?.trackId;
    const toId = resolvedQueuedTrack?.id || nextDeck?.trackId;
    if (!fromId || !toId) return;
    try {
      await api(`/transitions/${encodeURIComponent(fromId)}/${encodeURIComponent(toId)}`, {
        method: "DELETE",
      });
      setRecipes((prev) => {
        const next = { ...prev };
        delete next[`${fromId}->${toId}`];
        return next;
      });
      setBusy("Transition recipe cleared.");
      setTimeout(() => setBusy(""), 1800);
    } catch (e) { setError(String(e)); }
  }, [leadDeck?.trackId, resolvedQueuedTrack?.id, nextDeck?.trackId]);

  const reorderQueue = useCallback((fromIdx, toIdx) => {
    const curIds = effectiveQueue.map((t) => t.id);
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= curIds.length || toIdx >= curIds.length || fromIdx === toIdx) return;
    const next = [...curIds];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setManualQueueIds(next);
  }, [effectiveQueue]);

  const removeFromQueue = useCallback((trackId) => {
    if (!trackId) return;
    setRemovedQueueIds((prev) => {
      const next = new Set(prev);
      next.add(trackId);
      return next;
    });
    setManualQueueIds((prev) => (Array.isArray(prev) ? prev.filter((id) => id !== trackId) : prev));
  }, []);

  const resetQueue = useCallback(() => {
    setManualQueueIds(null);
    setRemovedQueueIds(new Set());
  }, []);

  const exportMixtape = useCallback(async () => {
    if (exportingMixtape) return;
    const seen = new Set();
    const list = [];
    for (const t of [currentTrack, resolvedQueuedTrack, ...effectiveQueue]) {
      if (!t?.id || seen.has(t.id)) continue;
      const full = tracks.find((x) => x.id === t.id) || t;
      if (full.size > 0) {
        seen.add(full.id);
        list.push(full);
      }
    }
    if (!list.length) {
      setError("No playable tracks in queue to export.");
      return;
    }
    setError("");
    setExportingMixtape({ stage: "decoding", pct: 0 });
    try {
      const { blob, duration, trackCount } = await renderMixtape(list, {
        style: mixStyle,
        bars: mixBars,
        recipes,
        onProgress: (p) => setExportingMixtape(p),
      });
      downloadBlob(blob, "dj-mixtape.wav");
      setBusy(`Exported ${trackCount}-track mixtape (${Math.round(duration)}s) as WAV.`);
      setTimeout(() => setBusy(""), 3000);
    } catch (e) {
      setError(`Mixtape export failed: ${String(e)}`);
    } finally {
      setExportingMixtape(null);
    }
  }, [exportingMixtape, currentTrack, resolvedQueuedTrack, effectiveQueue, tracks, mixStyle, mixBars, recipes]);

  const previewMix = useCallback(async () => {
    const decks = decksRef.current;
    if (!decks || !automixRef.current) return;
    const playing = [0, 1].filter((i) => decks[i]?.playing);
    const li = playing.length === 1 ? playing[0] : leadIndex;
    const ni = 1 - li;
    const deck = decks[li];
    if (!deck?.buffer) return;
    const cur = latest.current;
    const pairRecipe = deck.trackId && decks[ni]?.trackId
      ? cur.recipes?.[`${deck.trackId}->${decks[ni].trackId}`]
      : null;
    const triggerAt = pickTransitionTrigger(
      deck, cur.sections[li], pairRecipe?.bars ?? cur.mixBars, pairRecipe?.cue_out ?? null
    ) ?? Math.max(0, deck.duration - 12);
    deck.seek(Math.max(0, triggerAt - 4));
    if (!deck.playing) deck.play();
    setDeckState((x) => x + 1);
    await cur.startAutoMix(li);
  }, [leadIndex]);

  const handleHoldFxStart = useCallback((fx) => {
    leadDeck?.engageHoldFx?.(fx);
    setActiveFx(fx);
  }, [leadDeck]);

  const handleHoldFxEnd = useCallback((fx) => {
    leadDeck?.releaseHoldFx?.(fx);
    setActiveFx((cur) => (cur === fx ? null : cur));
  }, [leadDeck]);

  const clearSearchResults = useCallback(() => setSearchResults([]), []);

  latest.current.recipes = recipes;
  latest.current.effectiveQueue = effectiveQueue;
  latest.current.removedQueueIds = removedQueueIds;

  const deckView = (i) => (
    <DeckView
      key={i}
      index={i}
      version={deckState}
      active={activeDeck === i}
      deck={decksRef.current?.[i] || EMPTY_DECK}
      analysis={analyses[i]}
      waveform={waves[i]}
      eq={eqs[i]}
      autoMixTo={autoMixTo}
      hotCues={cues[i]}
      sections={sections[i]}
      marks={mixHints.marks[i]}
      mixHint={mixHints.hints[i]}
      separating={separating[i]}
      stemNames={stemNames[i]}
      stemMix={stemMix[i]}
      {...deckHandlers[i]}
    />
  );

  return (
    <>
      <div className="haze" aria-hidden="true" />
      <div className="club-grid" aria-hidden="true" />
      <div className={`app ${focusMode ? "focus-mode" : ""}`}>
      <header>
        <h1 data-text="YouTube DJ">YouTube DJ</h1>
        <div className="mode-switch" role="tablist" aria-label="View mode">
          <button
            role="tab"
            aria-selected={viewMode === "mix"}
            className={viewMode === "mix" ? "on" : ""}
            onClick={() => setViewMode("mix")}
          >MIX MODE</button>
          <button
            role="tab"
            aria-selected={viewMode === "decks"}
            className={viewMode === "decks" ? "on" : ""}
            onClick={() => setViewMode("decks")}
          >PRO DECKS</button>
        </div>
        {!ready && <button className="primary" onClick={initAudio}>Enable Audio</button>}
        {ready && <span className="live-badge">Audio live</span>}
        <span className="hint">Only download audio you have rights to use.</span>
        <div className="vibe" title="Master bus energy"><span /></div>
        <div className="health" title={health ? `node: ${health.node} · ffmpeg: ${health.ffmpeg}` : "backend unreachable"}>
          <span className={`dot ${health ? "ok" : "bad"}`} />
          {health ? `${tracks.length} tracks` : "backend offline"}
          {health && !health.node && <span className="warn">· node missing</span>}
          {health && !health.ffmpeg && <span className="warn">· ffmpeg missing</span>}
        </div>
        {viewMode === "mix" && (
          <button
            className={showMixVisuals ? "on" : ""}
            onClick={() => setShowMixVisuals((v) => !v)}
            title="Show/hide live visuals and MIDI"
          >VISUALS</button>
        )}
        <button
          className={helpOpen ? "on" : ""}
          onClick={() => setHelpOpen((v) => !v)}
          aria-label="Help: quick-start and keyboard shortcuts"
          title="Quick start & keyboard shortcuts (?)"
        >? HELP</button>
        <button
          className={focusMode ? "on" : ""}
          onClick={() => setFocusMode((v) => !v)}
          aria-label={focusMode ? "Exit focus mode" : "Focus mode: hide side panels"}
          title="Hide side panels while mixing (Esc to exit)"
        >{focusMode ? "EXIT FOCUS" : "FOCUS MODE"}</button>
      </header>

      <main>

      {!focusMode && missingCount > 0 && (
        <div className="recovery-banner" role="status">
          <span>
            <strong>{missingCount} track{missingCount === 1 ? "" : "s"} need audio.</strong>
            {" "}Paste the original YouTube URL to restore the file and keep its cues.
          </span>
          <button onClick={() => urlInputRef.current?.focus()}>FOCUS URL</button>
        </div>
      )}

      <ToastStack error={error} busy={busy} onDismissError={() => setError("")} />

      {focusMode && <UtilityRow {...utilityProps} focusMode />}

      {viewMode === "mix" && (
        <SpotifyMixView
          ready={ready}
          onStartMix={startSpotifyMix}
          leadDeck={leadDeck}
          leadAnalysis={analyses[leadIndex]}
          leadWaveform={waves[leadIndex]}
          leadSections={sections[leadIndex]}
          leadMarks={mixHints.marks[leadIndex]}
          nextDeck={nextDeck}
          nextAnalysis={analyses[nextIndex]}
          queuedTrack={resolvedQueuedTrack}
          autoDj={autoDj}
          setAutoDj={setAutoDj}
          autoMixing={autoMixing}
          mixProgress={mixProgress}
          countdownSec={countdownSec}
          mixStyle={mixStyle}
          setMixStyle={setMixStyle}
          mixBars={mixBars}
          setMixBars={setMixBars}
          onMixNow={() => startAutoMix(leadIndex)}
          onSkipNext={skipAutoQueue}
          onTogglePlay={() => { leadDeck.toggle(); setDeckState((x) => x + 1); }}
          onSeekLead={(sec) => { leadDeck.seek(sec); setDeckState((x) => x + 1); }}
          meterTap={meterTapRef.current}
          queue={effectiveQueue}
          onPlayNext={promoteToNext}
          onReorderQueue={reorderQueue}
          onRemoveFromQueue={removeFromQueue}
          onResetQueue={resetQueue}
          onExportMixtape={exportMixtape}
          exportingMixtape={exportingMixtape}
          recipeSaved={recipeSaved}
          onSaveRecipe={saveRecipe}
          onDeleteRecipe={deleteRecipe}
          onOpenHelp={() => setHelpOpen(true)}
          leadCues={cues[leadIndex]}
          onJumpCue={(idx) => {
            if (!leadDeck?.buffer) return;
            const target = cues[leadIndex]?.[idx] ?? ((idx + 1) / 10) * leadDeck.duration;
            leadDeck.seek(target);
            setDeckState((x) => x + 1);
          }}
          onSetCue={(idx) => {
            if (!leadDeck?.buffer) return;
            const pos = leadDeck.position();
            const curCues = { ...(cues[leadIndex] || {}), [idx]: pos };
            setCues((prev) => prev.map((c, j) => (j === leadIndex ? curCues : c)));
            if (leadDeck.trackId) {
              patchState({ cuesByTrack: { ...loadState().cuesByTrack, [leadDeck.trackId]: curCues } });
            }
            setDeckState((x) => x + 1);
          }}
          activePad={activePad}
          onTriggerPad={triggerPad}
          onPreviewMix={previewMix}
          activeFx={activeFx}
          onHoldFxStart={handleHoldFxStart}
          onHoldFxEnd={handleHoldFxEnd}
          harmonicMatch={harmonicMix}
          trackCount={playableCount}
        />
      )}

      <LibraryPanel
        urlInputRef={urlInputRef}
        tracks={tracks}
        visibleTracks={visibleTracks}
        loadedIds={loadedIds}
        activeDeck={activeDeck}
        search={search}
        setSearch={setSearch}
        sortBy={sortBy}
        setSortBy={setSortBy}
        url={url}
        setUrl={setUrl}
        download={stable.download}
        searchResults={searchResults}
        searching={searching}
        onDownloadUrl={stable.downloadUrl}
        onClearSearchResults={clearSearchResults}
        busy={busy}
        ready={ready}
        enrichingId={enrichingId}
        fmtSize={fmtSize}
        mixMode={viewMode === "mix"}
        playTrackNow={stable.playTrackNow}
        loadTrack={stable.loadTrack}
        downloadLocal={stable.downloadLocal}
        redownloadTrack={stable.redownloadTrack}
        enrichTrack={stable.enrichTrack}
        removeTrack={stable.removeTrack}
      />

      {viewMode === "decks" && (
        <>
          <div className="deck-switcher" role="tablist" aria-label="Visible deck">
            {[0, 1].map((i) => (
              <button
                key={i}
                role="tab"
                aria-selected={mobileDeck === i}
                className={mobileDeck === i ? "on" : ""}
                onClick={() => setMobileDeck(i)}
              >DECK {i === 0 ? "A" : "B"}</button>
            ))}
          </div>

          {ready && (
            <BeatGridStrip
              deckA={decksRef.current?.[0] || EMPTY_DECK}
              deckB={decksRef.current?.[1] || EMPTY_DECK}
              analysisA={analyses[0]}
              analysisB={analyses[1]}
            />
          )}

          <section className={`stage ${narrow ? "single-deck" : ""}`}>
            {!narrow || mobileDeck === 0 ? deckView(0) : null}

            <MixerPanel
              cross={cross}
              ready={ready}
              applyCross={applyCross}
              keyA={keyA}
              keyB={keyB}
              harmonicMix={harmonicMix}
              masterVol={masterVol}
              setMasterGain={setMasterGain}
              deckGains={deckGains}
              setChannelGain={setChannelGain}
              linked={linked}
              setLinked={setLinked}
              recording={recording}
              recSecs={recSecs}
              toggleRecord={toggleRecord}
              fmtClock={fmtClock}
              activeDeck={activeDeck}
              autoMixing={autoMixing}
              startAutoMix={startAutoMix}
              autoDj={autoDj}
              setAutoDj={setAutoDj}
              mixStyle={mixStyle}
              setMixStyle={setMixStyle}
              meterTap={meterTapRef.current}
              mixProgress={mixProgress}
              queuedTrack={queuedTrack}
              onSkipQueue={skipAutoQueue}
              recBlob={recBlob}
              exporting={exporting}
              downloadRecording={downloadRecording}
              discardRecording={discardRecording}
            />

            {!narrow || mobileDeck === 1 ? deckView(1) : null}
          </section>

          <HarmonicPanel
            targetKey={targetKey}
            activeBpm={activeBpm}
            activeCamelot={activeCamelot}
            wheelKey={wheelKey}
            setWheelKey={setWheelKey}
            suggestions={suggestions}
            loadTrack={stable.loadTrack}
          />

          <SamplerPanel
            activeDeck={activeDeck}
            slices={slices}
            activePad={activePad}
            dual={dual}
            ready={ready}
            makeSlices={makeSlices}
            triggerPad={triggerPad}
            setDual={setDual}
          />
        </>
      )}

      {!focusMode && (viewMode === "decks" || showMixVisuals) && <UtilityRow {...utilityProps} />}

      {helpOpen && (
        <div className="help-backdrop" role="dialog" aria-modal="true" aria-label="Quick start and keyboard shortcuts" onClick={() => setHelpOpen(false)}>
          <div className="help-modal" onClick={(e) => e.stopPropagation()}>
            <div className="help-head">
              <strong>HOW TO USE YOUTUBE DJ</strong>
              <button ref={helpCloseRef} type="button" onClick={() => setHelpOpen(false)} aria-label="Close help">CLOSE</button>
            </div>
            <ol className="help-steps">
              <li><b>1. Add songs:</b> Paste a YouTube link in the Library below and click <b>Download</b> (or use existing tracks).</li>
              <li><b>2. Spotify Mix:</b> Stay in <b>MIX MODE</b> and click <b>START MIX</b> — audio enables, Track 1 plays, Track 2 preloads harmonically, and <b>AUTO-DJ</b> blends songs automatically at the outro.</li>
              <li><b>3. Live control:</b> Use the keyboard anytime to jump song parts (<code>0-9</code>), fire sample slices (<code>Q-F</code>), or switch to <b>PRO DECKS</b> for manual EQ, loops, stems, and beatgrids.</li>
            </ol>
            <div className="help-subhead">KEYBOARD SHORTCUTS</div>
            <div className="help-grid">
              <div><kbd>1</kbd>–<kbd>8</kbd></div><span>Jump to Hot Cue 1–8 (or 10%–80% of track if unset, like YouTube)</span>
              <div><kbd>Shift</kbd>+<kbd>1</kbd>–<kbd>8</kbd></div><span>Save current playhead position as Hot Cue 1–8</span>
              <div><kbd>0</kbd> / <kbd>9</kbd></div><span>Jump to start (0%) / near end (90%)</span>
              <div><kbd>Q</kbd><kbd>W</kbd><kbd>E</kbd><kbd>R</kbd> <kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><kbd>F</kbd></div><span>Trigger slice sampler pads 1–8</span>
              <div><kbd>Space</kbd></div><span>Play / Pause active deck</span>
              <div><kbd>←</kbd> / <kbd>→</kbd></div><span>Seek -5s / +5s</span>
              <div><kbd>[</kbd> / <kbd>]</kbd></div><span>Beat-jump -4 / +4 beats</span>
              <div><kbd>M</kbd></div><span>Mix Now (start AutoMix transition immediately)</span>
              <div><kbd>X</kbd></div><span>Switch active deck (A / B)</span>
              <div><kbd>?</kbd> / <kbd>Esc</kbd></div><span>Toggle this help / exit focus mode</span>
            </div>
          </div>
        </div>
      )}

      <span className="version" data-v={deckState} />
      </main>
      </div>
    </>
  );
}