import React, { useEffect, useRef, useState } from "react";
import LiveWave from "./LiveWave.jsx";

const fmtClock = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const STYLES = [
  { value: "auto", label: "Auto" },
  { value: "bass-swap", label: "Bass Swap" },
  { value: "filter", label: "Filter" },
  { value: "vocal-swap", label: "Vocal Swap" },
  { value: "smooth", label: "Smooth" },
];

const BAR_OPTIONS = [4, 8, 16];
const PAD_KEYS = ["Q", "W", "E", "R", "A", "S", "D", "F"];
const SHORT_PART = { intro: "INTRO", build: "BUILD", drop: "DROP", breakdown: "BRK", groove: "GRV", outro: "OUT" };
const HOLD_FX = [
  { id: "echo-out", label: "ECHO OUT" },
  { id: "hpf-sweep", label: "HPF SWEEP" },
  { id: "loop-4", label: "4-BEAT LOOP" },
  { id: "bass-drop", label: "BASS DROP" },
];

function phaseLabel(mixProgress) {
  const phase = String(mixProgress?.phase || "").toLowerCase();
  const style = String(mixProgress?.style || "").toLowerCase();
  if (phase === "cue") return "CUE";
  if (phase === "blend") return "BLEND";
  if (phase === "swap") {
    if (style === "vocal-swap") return "VOCAL SWAP";
    if (style === "filter") return "FILTER SWEEP";
    if (style === "smooth") return "GLIDE";
    return "BASS SWAP";
  }
  if (phase === "finish") return "GLIDE";
  return phase ? phase.toUpperCase() : "BLEND";
}

export default function SpotifyMixView({
  ready = false,
  onStartMix,
  leadDeck = null,
  leadAnalysis = null,
  leadWaveform = null,
  leadSections = null,
  leadMarks = null,
  nextDeck = null,
  nextAnalysis = null,
  queuedTrack = null,
  autoDj = false,
  setAutoDj,
  autoMixing = false,
  mixProgress = null,
  countdownSec = null,
  mixStyle = "auto",
  setMixStyle,
  mixBars = 8,
  setMixBars,
  onMixNow,
  onSkipNext,
  onTogglePlay,
  onSeekLead,
  meterTap = null,
  queue = [],
  onPlayNext,
  harmonicMatch = null,
  trackCount = 0,
  onReorderQueue = null,
  onRemoveFromQueue = null,
  onResetQueue = null,
  onExportMixtape = null,
  exportingMixtape = null,
  recipeSaved = false,
  onSaveRecipe = null,
  onDeleteRecipe = null,
  onOpenHelp = null,
  leadCues = {},
  onJumpCue = null,
  onSetCue = null,
  activePad = null,
  onTriggerPad = null,
  onPreviewMix = null,
  activeFx = null,
  onHoldFxStart = null,
  onHoldFxEnd = null,
}) {
  const mixMeterRef = useRef(null);
  const kickMeterRef = useRef(null);
  const [dragIdx, setDragIdx] = useState(null);
  const [dragOverIdx, setDragOverIdx] = useState(null);
  const [showSettings, setShowSettings] = useState(false);

  const isActive = Boolean(ready && leadDeck?.buffer);

  useEffect(() => {
    const mixEl = mixMeterRef.current;
    const kickEl = kickMeterRef.current;
    if (!isActive || !meterTap || typeof meterTap.getLevels !== "function") {
      if (mixEl) mixEl.style.transform = "scaleX(0.05)";
      if (kickEl) kickEl.style.transform = "scaleX(0.02)";
      return;
    }
    let rafId = 0;
    const tick = () => {
      const levels = meterTap.getLevels();
      const mix = Math.max(0.02, Math.min(1, Number(levels?.mix) || 0));
      const kick = Math.max(0.02, Math.min(1, Number(levels?.kick) || 0));
      if (mixMeterRef.current) {
        mixMeterRef.current.style.transform = `scaleX(${mix.toFixed(3)})`;
      }
      if (kickMeterRef.current) {
        kickMeterRef.current.style.transform = `scaleX(${kick.toFixed(3)})`;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isActive, meterTap]);

  if (!isActive) {
    return (
      <section className="spotify-mix">
        <div className="spotify-mix-hero">
          <span className="mix-eyebrow">SPOTIFY MIX ENGINE</span>
          <h2>One-Click Seamless DJ Mix</h2>
          <p className="hint">
            Harmonic queue ordering, beatmatched phrase transitions, and smart vocal or bass swaps — zero manual setup.
          </p>
          <button
            type="button"
            className="primary spotify-mix-start"
            disabled={trackCount === 0}
            onClick={() => onStartMix?.()}
          >
            START MIX
          </button>
          <span className="mix-hero-meta">
            {trackCount === 0
              ? "Add or download playable tracks in the library below to begin."
              : `${trackCount} PLAYABLE TRACK${trackCount === 1 ? "" : "S"} READY · SMART AUTO-DJ`}
          </span>
        </div>
      </section>
    );
  }

  const leadDur = leadDeck.duration || leadAnalysis?.duration || 1;
  const leadBpm = leadAnalysis?.bpm ? Math.round(leadAnalysis.bpm) : null;
  const leadKey = leadAnalysis?.camelot || leadAnalysis?.key || null;
  const leadArtist = leadDeck.artist || leadAnalysis?.artist || "";

  const nextTitle = queuedTrack?.title || nextDeck?.title || queuedTrack?.filename || "";
  const nextArtist = queuedTrack?.artist || "";
  const nextBpmVal = nextAnalysis?.bpm ?? queuedTrack?.bpm ?? null;
  const nextBpm = nextBpmVal ? Math.round(nextBpmVal) : null;
  const nextKey = nextAnalysis?.camelot || queuedTrack?.camelot || nextAnalysis?.key || queuedTrack?.key || null;

  const progressPct = mixProgress
    ? Math.max(0, Math.min(1, Number(mixProgress.progress) || 0))
    : 0;
  const markerX = 12 + progressPct * 176;
  const upcoming = Array.isArray(queue) ? queue.slice(0, 5) : [];

  const arcPoints = (() => {
    const bpms = [];
    if (leadBpm != null && leadBpm > 0) bpms.push({ bpm: leadBpm, role: "lead" });
    if (nextBpm != null && nextBpm > 0) bpms.push({ bpm: nextBpm, role: "next" });
    for (const t of upcoming) {
      const b = Number(t?.bpm);
      if (Number.isFinite(b) && b > 0) bpms.push({ bpm: Math.round(b), role: "queue" });
    }
    if (bpms.length < 2) return null;
    const minBpm = Math.min(...bpms.map((p) => p.bpm));
    const maxBpm = Math.max(...bpms.map((p) => p.bpm));
    const span = Math.max(4, maxBpm - minBpm);
    const padX = 10;
    const spanX = 280;
    const pts = bpms.map((p, i) => {
      const x = padX + (bpms.length === 1 ? spanX / 2 : (i / (bpms.length - 1)) * spanX);
      const norm = (p.bpm - minBpm) / span;
      const y = 32 - norm * 22;
      return { ...p, x, y };
    });
    const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const area = `${pts[0].x.toFixed(1)},36 ${poly} ${pts[pts.length - 1].x.toFixed(1)},36`;
    return { pts, poly, area, minBpm, maxBpm };
  })();

  const exportLabel = exportingMixtape
    ? `${String(exportingMixtape.stage || "EXPORT").toUpperCase()} ${Math.round(exportingMixtape.pct ?? 0)}%`
    : "EXPORT WAV";

  return (
    <section className="spotify-mix">
      <div className="mix-stage">
        {/* 1. NOW PLAYING */}
        <div className="mix-card mix-now">
          <div className="mix-card-head">
            <span className="mix-eyebrow">NOW PLAYING</span>
            <span className={`mix-state-pill ${leadDeck.playing ? "live" : ""}`}>
              {leadDeck.playing ? "LIVE" : "PAUSED"}
            </span>
          </div>

          <div className="mix-track-block">
            <h3 className="mix-track-title" title={leadDeck.title || undefined}>
              {leadDeck.title || "Untitled Track"}
            </h3>
            {leadArtist && <div className="mix-track-artist" title={leadArtist}>{leadArtist}</div>}
            <div className="mix-pills">
              {leadBpm != null && <span className="badge bpm">{leadBpm} BPM</span>}
              {leadKey && <span className="badge key">{leadKey}</span>}
              {leadDeck.rate && Math.abs(leadDeck.rate - 1) > 0.005 && (
                <span className="badge">{leadDeck.rate.toFixed(2)}x</span>
              )}
            </div>
          </div>

          <div className="mix-wave-slot">
            <LiveWave
              deck={leadDeck}
              peaks={leadWaveform}
              duration={leadDur}
              beats={leadAnalysis?.beats}
              sections={leadSections}
              marks={leadMarks}
              label="Now playing waveform"
              disabled={!leadDeck.buffer}
              onSeek={(s) => onSeekLead?.(s)}
            />
          </div>

          {onJumpCue && (
            <div className="mix-cues" role="group" aria-label="Song parts and hot cues 1 to 8">
              {Array.from({ length: 8 }, (_, i) => {
                const t = leadCues?.[i];
                const part = t != null
                  ? leadSections?.find((s) => Math.abs(s.start - t) < 0.05)?.label || null
                  : null;
                const label = t != null
                  ? (part ? SHORT_PART[part] || part.toUpperCase() : fmtClock(t))
                  : `${(i + 1) * 10}%`;
                return (
                  <button
                    key={i}
                    type="button"
                    className={t != null ? "set" : ""}
                    data-part={part || undefined}
                    onClick={(e) => (e.shiftKey && onSetCue ? onSetCue(i) : onJumpCue(i))}
                    title={t != null ? `Key ${i + 1}: jump to ${part || fmtClock(t)} (Shift+click to overwrite)` : `Key ${i + 1}: jump to ${(i + 1) * 10}% (Shift+click to save cue)`}
                  >
                    <b>{i + 1}</b>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="mix-now-controls">
            <button
              type="button"
              className={`mix-play-btn ${leadDeck.playing ? "on" : ""}`}
              onClick={() => onTogglePlay?.()}
            >
              {leadDeck.playing ? "PAUSE" : "PLAY"}
            </button>
            <div className="mix-meters">
              <div className="meter-row">
                <span>MIX</span>
                <div className="meter">
                  <i ref={mixMeterRef} className={meterTap ? "live" : undefined} />
                </div>
              </div>
              <div className="meter-row">
                <span>KICK</span>
                <div className="meter">
                  <i ref={kickMeterRef} className={meterTap ? "kick live" : "kick"} />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 2. TRANSITION BRIDGE */}
        <div className="mix-card mix-bridge">
          <div className="mix-card-head">
            <span className="mix-eyebrow">TRANSITION BRIDGE</span>
            <span className="mix-bridge-bars">{mixBars} BARS</span>
          </div>

          <div className="bridge-curve-wrap" aria-hidden="true">
            <svg className="bridge-svg" viewBox="0 0 200 72" preserveAspectRatio="none">
              <line x1="12" y1="60" x2="188" y2="60" className="bridge-axis" />
              <line x1="100" y1="10" x2="100" y2="62" className="bridge-mid" />
              <path
                d="M 12 16 C 72 16, 128 58, 188 58"
                className="bridge-curve out"
              />
              <path
                d="M 12 58 C 72 58, 128 16, 188 16"
                className="bridge-curve in"
              />
              {mixProgress && (
                <>
                  <line
                    x1={markerX}
                    y1="8"
                    x2={markerX}
                    y2="64"
                    className="bridge-playhead"
                  />
                  <circle cx={markerX} cy="37" r="3.5" className="bridge-dot" />
                </>
              )}
            </svg>
            <div className="bridge-legend">
              <span className="out">OUT</span>
              <span className="in">IN</span>
            </div>
          </div>

          {mixProgress ? (
            <div className="bridge-status active" role="status" aria-live="polite">
              <div className="mix-progress-head">
                <span className="mix-progress-bar-count">
                  MIXING · BAR {mixProgress.bar}/{mixProgress.totalBars}
                </span>
                <span className="mix-progress-phase">{phaseLabel(mixProgress)}</span>
              </div>
              <div className="mix-progress-track">
                <span style={{ transform: `scaleX(${progressPct.toFixed(4)})` }} />
              </div>
            </div>
          ) : (
            <div className="bridge-status">
              <div className="bridge-countdown">
                {countdownSec != null ? `NEXT MIX IN ${fmtClock(countdownSec)}` : "READY"}
              </div>
              <div className="bridge-badges">
                {harmonicMatch === true && <span className="badge key">HARMONIC</span>}
                {harmonicMatch === false && <span className="badge missing">KEY CLASH</span>}
                {leadBpm != null && nextBpm != null && <span className="badge bpm">BPM SYNC</span>}
              </div>
            </div>
          )}

          <div className={`bridge-actions ${onPreviewMix ? "has-preview" : ""}`}>
            <button
              type="button"
              className="primary bridge-mix-now"
              disabled={!ready || autoMixing || trackCount < 2}
              onClick={() => onMixNow?.()}
            >
              {autoMixing ? "MIXING..." : "MIX NOW"}
            </button>
            {onPreviewMix && (
              <button
                type="button"
                className="bridge-preview-btn"
                disabled={!ready || autoMixing || trackCount < 2}
                onClick={() => onPreviewMix()}
                title="Jump to outro - 4s and audition the transition now"
              >
                PREVIEW MIX
              </button>
            )}
            <button
              type="button"
              className={`bridge-autodj ${autoDj ? "on" : ""}`}
              onClick={() => setAutoDj?.(!autoDj)}
            >
              {autoDj ? "AUTO-DJ ON" : "AUTO-DJ OFF"}
            </button>
          </div>

          <div className="bridge-settings-row">
            <button
              type="button"
              className={`mix-settings-toggle ${showSettings ? "on" : ""}`}
              onClick={() => setShowSettings((v) => !v)}
            >
              {showSettings ? "HIDE MIX SETTINGS" : "MIX SETTINGS"}
            </button>
          </div>

          {showSettings && leadDeck && queuedTrack && (onSaveRecipe || onDeleteRecipe) && (
            <div className="recipe-actions">
              {recipeSaved ? (
                <>
                  <span className="recipe-saved-pill">RECIPE SAVED</span>
                  {onDeleteRecipe && (
                    <button
                      type="button"
                      className="recipe-clear-btn danger"
                      disabled={autoMixing}
                      onClick={() => onDeleteRecipe()}
                      title="Remove saved transition recipe for this track pair"
                    >
                      CLEAR
                    </button>
                  )}
                </>
              ) : (
                onSaveRecipe && (
                  <button
                    type="button"
                    className="recipe-save-btn"
                    disabled={autoMixing}
                    onClick={() => onSaveRecipe()}
                    title="Remember current transition style and bars for this A->B track pair"
                  >
                    SAVE RECIPE
                  </button>
                )
              )}
            </div>
          )}
        </div>

        {/* 3. UP NEXT */}
        <div className="mix-card mix-next">
          <div className="mix-card-head">
            <span className="mix-eyebrow">UP NEXT</span>
            <button
              type="button"
              className="up-next-skip"
              disabled={!ready || autoMixing || !queuedTrack}
              onClick={() => onSkipNext?.()}
              title="Skip queued track and preload next match"
            >
              SKIP
            </button>
          </div>

          <div className="mix-track-block">
            <h3 className="mix-track-title" title={nextTitle || undefined}>
              {nextTitle || "No track queued"}
            </h3>
            {nextArtist && <div className="mix-track-artist" title={nextArtist}>{nextArtist}</div>}
            <div className="mix-pills">
              {nextBpm != null && <span className="badge bpm">{nextBpm} BPM</span>}
              {nextKey && <span className="badge key">{nextKey}</span>}
              {!nextTitle && <span className="hint">Add another track to enable transitions</span>}
            </div>
          </div>

          {showSettings && (
            <>
              <div className="mix-control-block">
                <span className="group-label">STYLE</span>
                <div className="style-pills" role="group" aria-label="Transition style">
                  {STYLES.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      className={mixStyle === s.value ? "on" : ""}
                      disabled={autoMixing}
                      onClick={() => setMixStyle?.(s.value)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mix-control-block">
                <span className="group-label">BARS</span>
                <div className="bars-pills" role="group" aria-label="Transition length in bars">
                  {BAR_OPTIONS.map((b) => (
                    <button
                      key={b}
                      type="button"
                      className={mixBars === b ? "on" : ""}
                      disabled={autoMixing}
                      onClick={() => setMixBars?.(b)}
                    >
                      {b} BARS
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {onTriggerPad && (
        <div className="mix-sampler-strip" role="group" aria-label="Quick sampler pads Q to F">
          <span className="mix-eyebrow">SAMPLE PADS</span>
          <div className="mix-sampler-pads">
            {PAD_KEYS.map((keyCap, i) => (
              <button
                key={keyCap}
                type="button"
                className={activePad === i ? "hit" : ""}
                onMouseDown={() => onTriggerPad(i)}
                title={`Trigger slice ${i + 1} (key ${keyCap})`}
              >
                <span>{i + 1}</span>
                <kbd className="pad-key">{keyCap}</kbd>
              </button>
            ))}
          </div>
        </div>
      )}

      {onHoldFxStart && (
        <div className="mix-fx-strip" role="group" aria-label="Hold-to-trigger live FX pads">
          <span className="mix-eyebrow">HOLD FX</span>
          <div className="mix-fx-pads">
            {HOLD_FX.map((fx) => {
              const isHit = activeFx === fx.id;
              return (
                <button
                  key={fx.id}
                  type="button"
                  className={isHit ? "hit" : ""}
                  aria-pressed={isHit}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    onHoldFxStart(fx.id);
                  }}
                  onPointerUp={() => onHoldFxEnd?.(fx.id)}
                  onPointerLeave={() => {
                    if (isHit) onHoldFxEnd?.(fx.id);
                  }}
                  onPointerCancel={() => onHoldFxEnd?.(fx.id)}
                  onKeyDown={(e) => {
                    if ((e.key === " " || e.key === "Enter") && !e.repeat) {
                      e.preventDefault();
                      onHoldFxStart(fx.id);
                    }
                  }}
                  onKeyUp={(e) => {
                    if (e.key === " " || e.key === "Enter") {
                      e.preventDefault();
                      onHoldFxEnd?.(fx.id);
                    }
                  }}
                >
                  {fx.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* UP NEXT QUEUE */}
      <div className="mix-queue">
        <div className="mix-queue-head">
          <div className="mix-queue-title-group">
            <span className="mix-eyebrow">UP NEXT QUEUE</span>
            <span className="hint">
              {upcoming.length > 0 ? `Next ${upcoming.length} · drag or use arrows to reorder` : "Queue empty"}
            </span>
          </div>
          {showSettings && (onResetQueue || onExportMixtape) && (
            <div className="mix-queue-tools">
              {onResetQueue && (
                <button
                  type="button"
                  className="mix-queue-tool-btn"
                  disabled={autoMixing}
                  onClick={() => onResetQueue()}
                  title="Reset custom queue order to automatic harmonic ordering"
                >
                  AUTO-SORT
                </button>
              )}
              {onExportMixtape && (
                <button
                  type="button"
                  className="mix-queue-tool-btn"
                  disabled={Boolean(exportingMixtape) || trackCount === 0}
                  onClick={() => onExportMixtape()}
                  title="Render and download the full continuous mix as a WAV file"
                >
                  {exportLabel}
                </button>
              )}
            </div>
          )}
        </div>

        {showSettings && arcPoints && (
          <div className="energy-arc" aria-label={`BPM energy arc from ${arcPoints.minBpm} to ${arcPoints.maxBpm} BPM`}>
            <div className="energy-arc-head">
              <span className="group-label">ENERGY ARC</span>
              <span className="energy-arc-range">
                {arcPoints.minBpm} - {arcPoints.maxBpm} BPM
              </span>
            </div>
            <svg className="energy-arc-svg" viewBox="0 0 300 40" preserveAspectRatio="none">
              <polygon points={arcPoints.area} className="energy-arc-area" />
              <polyline points={arcPoints.poly} className="energy-arc-line" />
              {arcPoints.pts.map((p, i) => (
                <circle
                  key={i}
                  cx={p.x}
                  cy={p.y}
                  r={p.role === "lead" ? 3.2 : 2.4}
                  className={`energy-arc-dot ${p.role}`}
                />
              ))}
            </svg>
          </div>
        )}

        {upcoming.length === 0 ? (
          <div className="mix-queue-empty hint">
            No additional tracks queued. Add or download more tracks in the library below.
          </div>
        ) : (
          <ul className="mix-queue-list">
            {upcoming.map((track, idx) => {
              const title = track.title || track.filename || "Untitled";
              const bpm = track.bpm ? Math.round(track.bpm) : null;
              const keyTag = track.camelot || track.key || null;
              const canDrag = Boolean(onReorderQueue) && !autoMixing;
              const rowClass = [
                "mix-queue-item",
                "queue-row",
                dragIdx === idx ? "dragging" : "",
                dragOverIdx === idx && dragIdx !== idx ? "drag-over" : "",
              ].filter(Boolean).join(" ");
              return (
                <li
                  className={rowClass}
                  key={track.id ?? `${title}-${idx}`}
                  draggable={canDrag}
                  onDragStart={(e) => {
                    if (!canDrag) return;
                    setDragIdx(idx);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(idx));
                  }}
                  onDragOver={(e) => {
                    if (!canDrag) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverIdx !== idx) setDragOverIdx(idx);
                  }}
                  onDragLeave={() => {
                    if (dragOverIdx === idx) setDragOverIdx(null);
                  }}
                  onDrop={(e) => {
                    if (!canDrag) return;
                    e.preventDefault();
                    const from = dragIdx != null ? dragIdx : Number(e.dataTransfer.getData("text/plain"));
                    if (Number.isInteger(from) && from !== idx) {
                      onReorderQueue?.(from, idx);
                    }
                    setDragIdx(null);
                    setDragOverIdx(null);
                  }}
                  onDragEnd={() => {
                    setDragIdx(null);
                    setDragOverIdx(null);
                  }}
                >
                  {onReorderQueue ? (
                    <span className="queue-drag-handle" title="Drag to reorder" aria-hidden="true">::</span>
                  ) : (
                    <span className="mix-queue-idx">{String(idx + 1).padStart(2, "0")}</span>
                  )}
                  <div className="mix-queue-info">
                    <span className="mix-queue-title" title={title}>{title}</span>
                    {track.artist && <span className="mix-queue-artist">{track.artist}</span>}
                  </div>
                  <div className="mix-queue-meta">
                    {bpm != null && <span className="badge bpm">{bpm} BPM</span>}
                    {keyTag && <span className="badge key">{keyTag}</span>}
                  </div>
                  <div className="queue-row-actions">
                    {onReorderQueue && (
                      <>
                        <button
                          type="button"
                          className="queue-move-btn"
                          disabled={autoMixing || idx === 0}
                          onClick={() => onReorderQueue(idx, idx - 1)}
                          aria-label={`Move ${title} up`}
                          title="Move up"
                        >^</button>
                        <button
                          type="button"
                          className="queue-move-btn"
                          disabled={autoMixing || idx === upcoming.length - 1}
                          onClick={() => onReorderQueue(idx, idx + 1)}
                          aria-label={`Move ${title} down`}
                          title="Move down"
                        >v</button>
                      </>
                    )}
                    <button
                      type="button"
                      className="mix-queue-btn"
                      disabled={autoMixing}
                      onClick={() => onPlayNext?.(track)}
                    >
                      QUEUE NEXT
                    </button>
                    {onRemoveFromQueue && (
                      <button
                        type="button"
                        className="queue-remove-btn danger"
                        disabled={autoMixing}
                        onClick={() => onRemoveFromQueue(track.id)}
                        aria-label={`Remove ${title} from queue`}
                        title="Remove from queue"
                      >x</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mix-keybar">
        <span>Keys: <kbd>0</kbd>-<kbd>9</kbd> jump song parts · <kbd>Q</kbd>-<kbd>F</kbd> sample pads · <kbd>Space</kbd> play · <kbd>←</kbd>/<kbd>→</kbd> ±5s · <kbd>M</kbd> mix now</span>
        {onOpenHelp && (
          <button type="button" className="mix-help-link" onClick={onOpenHelp}>ALL KEYS (?)</button>
        )}
      </div>
    </section>
  );
}
