import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { Deck, playSlice } from "./engine.js";
import { AutoMix, isHarmonic } from "./automix.js";
import { MidiManager, DEFAULT_MAP } from "./midi.js";
import { loadState, patchState, hydrateState } from "./persistence.js";
import { Visuals } from "./visuals.js";
import { Director, cueIndex } from "./director.js";
import { updateMix, lead } from "./mixState.js";
import { startCyberTheme } from "./cyber.js";
import LibraryPanel from "./components/LibraryPanel.jsx";
import DeckView from "./components/DeckView.jsx";
import MixerPanel from "./components/MixerPanel.jsx";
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
  const ctxRef = useRef(null);
  const masterRef = useRef(null);
  const decksRef = useRef(null);
  const gainsRef = useRef(null);
  const samplerRef = useRef(null);
  const automixRef = useRef(null);
  const midiRef = useRef(null);
  const restoredRef = useRef(false);
  const wasOfflineRef = useRef(false);
  const canvasRef = useRef(null);
  const visualsRef = useRef(null);
  const urlInputRef = useRef(null);

  const [ready, setReady] = useState(false);
  const [tracks, setTracks] = useState([]);
  const [url, setUrl] = useState("");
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
  const [slices, setSlices] = useState([]);
  const [stemNames, setStemNames] = useState([[], []]);
  const [stemMix, setStemMix] = useState([{}, {}]);
  const [wheelKey, setWheelKey] = useState(null);
  const [separating, setSeparating] = useState([false, false]);
  const [autoMixing, setAutoMixing] = useState(false);
  const [autoMixTo, setAutoMixTo] = useState(null);
  const [midi, setMidi] = useState({ status: "off", inputs: [] });
  const [linked, setLinked] = useState(false);
  const [dual, setDual] = useState(false);
  const [eqs, setEqs] = useState([{ low: 0, mid: 0, high: 0 }, { low: 0, mid: 0, high: 0 }]);
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [recBlob, setRecBlob] = useState(null);
  const [exporting, setExporting] = useState("");
  const recorderRef = useRef(null);
  const recBlobRef = useRef(null);
  const [visualOn, setVisualOn] = useState(false);
  const [visualBusy, setVisualBusy] = useState(false);
  const [visualAuto, setVisualAuto] = useState(false);
  const [visualCue, setVisualCue] = useState(null);
  const [videoRec, setVideoRec] = useState(false);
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

  const refreshTracks = useCallback(async () => {
    try { setTracks(await api("/tracks")); } catch (e) { setError(String(e)); }
  }, []);

  // The library is read-only data; load it on mount so the app never shows an
  // empty collection while the backend already has tracks.
  useEffect(() => { refreshTracks(); }, [refreshTracks]);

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
    visualsRef.current?.destroy();
    const next = new Visuals(canvasRef.current);
    next.onFrame = onVisualFrame;
    visualsRef.current = next;
    next.init(ctxRef.current, masterRef.current)
      .then(() => { if (!cancelled) next.start(); })
      .catch(() => {});
    return () => { cancelled = true; next.destroy(); };
  }, [focusMode]);

  const initAudio = () => {
    if (ctxRef.current) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const master = ctx.createGain();
    master.connect(ctx.destination);
    startCyberTheme(ctx, master);
    const gL = ctx.createGain(), gR = ctx.createGain();
    gL.connect(master); gR.connect(master);
    const dL = new Deck(ctx, gL), dR = new Deck(ctx, gR);
    const sampler = ctx.createGain(); sampler.connect(master);
    // Record tap on the master bus.
    const recDest = ctx.createMediaStreamDestination();
    master.connect(recDest);
    recorderRef.current = { dest: recDest, recorder: null, chunks: [], startAt: 0 };
    ctxRef.current = ctx; masterRef.current = master;
    decksRef.current = [dL, dR];
    gainsRef.current = [gL, gR];
    samplerRef.current = sampler;

    automixRef.current = new AutoMix(
      ctx, [dL, dR], [gL, gR],
      (v) => setCross(v),
      ({ harmonic, targetBpm, to }) => {
        setAutoMixTo(to);
        setBusy(harmonic
          ? `AutoMix: harmonic, syncing to ${targetBpm.toFixed(1)} BPM`
          : `AutoMix: keys not compatible — syncing to ${targetBpm.toFixed(1)} BPM anyway`);
      },
      () => { setAutoMixing(false); setAutoMixTo(null); setBusy(""); }
    );

    midiRef.current = new MidiManager((action, value) => handleMidi(action, value), (s) => setMidi(s));
    midiRef.current.map = { ...DEFAULT_MAP };

    setReady(true);
  };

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

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") { setFocusMode(false); return; }
      if (e.target.tagName === "INPUT") return;
      if (!decksRef.current) return;
      if (e.code === "Space") {
        e.preventDefault();
        decksRef.current[activeDeck].toggle();
        setDeckState((x) => x + 1);
      }
      if (e.key === "1") setActiveDeck(0);
      if (e.key === "2") setActiveDeck(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeDeck]);

  const applyCross = (v, store = true) => {
    setCross(v);
    const [gL, gR] = gainsRef.current;
    gL.gain.setTargetAtTime(Math.cos((v * Math.PI) / 2), ctxRef.current.currentTime, 0.01);
    gR.gain.setTargetAtTime(Math.sin((v * Math.PI) / 2), ctxRef.current.currentTime, 0.01);
    if (store) patchState({ cross: v });
  };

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

  // Record the visuals with the master mix as one video file.
  const stopVideoRec = () => {
    const rec = videoRecRef.current;
    if (rec?.recorder.state === "recording") rec.recorder.stop();
  };

  const toggleVideoRec = () => {
    if (videoRecRef.current?.recorder.state === "recording") { stopVideoRec(); return; }
    const canvas = canvasRef.current;
    if (!canvas?.captureStream || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record video from the visuals.");
      return;
    }
    const stream = canvas.captureStream(30);
    for (const track of recorderRef.current?.dest.stream.getAudioTracks() || []) stream.addTrack(track);
    const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      .find((m) => MediaRecorder.isTypeSupported(m)) || "";
    let recorder;
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch (e) {
      setError(`Video recording failed: ${String(e)}`);
      return;
    }
    const rec = { recorder, chunks: [] };
    recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
    recorder.onstop = () => {
      // Stop only the canvas track; the audio tracks belong to the mix recorder.
      for (const t of stream.getVideoTracks()) t.stop();
      videoRecRef.current = null;
      setVideoRec(false);
      const blob = new Blob(rec.chunks, { type: mime || "video/webm" });
      if (blob.size) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        downloadBlob(blob, `mixintheroom-visuals-${stamp}.webm`);
      }
    };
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

  const loadTrack = async (track, deckIndex, restore = false) => {
    if (!ready || !decksRef.current) {
      setError("Enable audio before loading a track.");
      return;
    }
    const deck = decksRef.current[deckIndex];
    if (!track.size) {
      setError(`No audio file for "${track.title || track.id}" (it was deleted or never downloaded). Re-download it from the library.`);
      return;
    }
    setBusy(`${restore ? "Restoring" : "Loading"} ${track.title || track.id}…`);
    try {
      await deck.load(`${API}/audio/${track.id}`);
      deck.title = track.title || track.id;
      deck.trackId = track.id;
      deck.activeStem = null;
      deck.stems = null;
      deck.seek(0);
      setStemNames((s) => s.map((x, i) => (i === deckIndex ? [] : x)));
      setStemMix((s) => s.map((x, i) => (i === deckIndex ? {} : x)));
      setDeckState((x) => x + 1);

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
    } catch (e) { setError(String(e)); }
    setBusy("");
  };

  const download = async () => {
    if (!url.trim()) return;
    setBusy("Downloading from YouTube…"); setError("");
    try {
      await api("/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      setUrl(""); await refreshTracks();
    } catch (e) { setError(String(e)); }
    setBusy("");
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
    const targets = dual ? [0, 1] : [activeDeck];
    for (const i of targets) {
      const deck = decksRef.current[i];
      const buffer = deck?._activeBuffer();
      if (!buffer) continue;
      const len = deck.duration / 8;
      playSlice(ctxRef.current, samplerRef.current, buffer, index * len, len, deck.rate);
    }
  };

  const startAutoMix = () => {
    // Transition from the currently-active (playing) deck to the other.
    const from = activeDeck;
    const ok = automixRef.current.start(from, 8);
    if (ok) setAutoMixing(true);
    else setError("AutoMix needs a playing deck and a loaded other deck.");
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
    setBusy("Looking up MusicBrainz…");
    setError("");
    try {
      const updated = await api(`/enrich/${id}`, { method: "POST" });
      setTracks((ts) => ts.map((t) => (t.id === id ? { ...t, ...updated } : t)));
      setBusy("Metadata updated from MusicBrainz.");
      setTimeout(() => setBusy(""), 2000);
    } catch (e) { setError(String(e)); }
    setBusy("");
  };

  // Rebuilt only when the loaded ids change, so memoized panels see a stable Set.
  const loadedKey = (decksRef.current || []).map((d) => d?.trackId || "").join(",");
  const loadedIds = useMemo(() => new Set(loadedKey.split(",").filter(Boolean)), [loadedKey]);
  const missingCount = tracks.filter((t) => !t.size).length;
  const utilityProps = {
    canvasRef, visualOn, visualBusy, ready,
    toggleVisuals, nextVisual, midi, connectMidi,
    signalVisual, visualAuto, toggleVisualAuto, visualCue,
    fullscreenVisual, videoRec, toggleVideoRec,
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
  const latest = useRef(null);
  latest.current = {
    analyzeDeck, syncDeck, setRateFor, setEqFor, separateDeck, setStemVolume, stemNames,
    loadTrack, downloadLocal, redownloadTrack, enrichTrack, removeTrack, download,
  };
  const stable = useMemo(() => {
    const call = (name) => (...args) => latest.current[name](...args);
    return {
      loadTrack: call("loadTrack"),
      downloadLocal: call("downloadLocal"),
      redownloadTrack: call("redownloadTrack"),
      enrichTrack: call("enrichTrack"),
      removeTrack: call("removeTrack"),
      download: call("download"),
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
        <button
          className={focusMode ? "on" : ""}
          onClick={() => setFocusMode((v) => !v)}
          aria-label={focusMode ? "Exit focus mode" : "Enter focus mode"}
          title="Hide side panels while mixing (Esc to exit)"
        >{focusMode ? "EXIT FOCUS" : "FOCUS MODE"}</button>
      </header>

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
        busy={busy}
        ready={ready}
        fmtSize={fmtSize}
        loadTrack={stable.loadTrack}
        downloadLocal={stable.downloadLocal}
        redownloadTrack={stable.redownloadTrack}
        enrichTrack={stable.enrichTrack}
        removeTrack={stable.removeTrack}
      />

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
        dual={dual}
        ready={ready}
        makeSlices={makeSlices}
        triggerPad={triggerPad}
        setDual={setDual}
      />

      {!focusMode && <UtilityRow {...utilityProps} />}

      <span className="version" data-v={deckState} />
      </div>
    </>
  );
}