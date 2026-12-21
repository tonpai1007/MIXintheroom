import { useRef, useCallback } from "react";
import { Deck, createMeterTap } from "../engine.js";
import { AutoMix } from "../automix.js";
import { MidiManager, DEFAULT_MAP } from "../midi.js";
import { patchState } from "../persistence.js";
import { startCyberTheme } from "../cyber.js";

export function useAudioEngine({
  onCross,
  onAutoMixInfo,
  onAutoMixDone,
  onAutoMixEq,
  onAutoMixProgress,
  onMidiAction,
  onMidiStatus,
  onReady,
} = {}) {
  const ctxRef = useRef(null);
  const masterRef = useRef(null);
  const decksRef = useRef(null);
  const gainsRef = useRef(null);
  const samplerRef = useRef(null);
  const meterTapRef = useRef(null);
  const recorderRef = useRef(null);
  const automixRef = useRef(null);
  const midiRef = useRef(null);

  const callbacksRef = useRef({});
  callbacksRef.current = {
    onCross,
    onAutoMixInfo,
    onAutoMixDone,
    onAutoMixEq,
    onAutoMixProgress,
    onMidiAction,
    onMidiStatus,
    onReady,
  };

  const applyCross = useCallback((v, store = true) => {
    callbacksRef.current.onCross?.(v);
    const gains = gainsRef.current;
    const ctx = ctxRef.current;
    if (gains && ctx) {
      const [gL, gR] = gains;
      gL.gain.setTargetAtTime(Math.cos((v * Math.PI) / 2), ctx.currentTime, 0.01);
      gR.gain.setTargetAtTime(Math.sin((v * Math.PI) / 2), ctx.currentTime, 0.01);
    }
    if (store) patchState({ cross: v });
  }, []);

  const initAudio = useCallback(() => {
    if (ctxRef.current) {
      return {
        ctx: ctxRef.current,
        decks: decksRef.current,
        gains: gainsRef.current,
        automix: automixRef.current,
      };
    }

    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    master.connect(limiter);
    limiter.connect(ctx.destination);

    meterTapRef.current = createMeterTap(ctx, limiter);
    startCyberTheme(ctx, master);

    const gL = ctx.createGain();
    const gR = ctx.createGain();
    gL.connect(master);
    gR.connect(master);

    const dL = new Deck(ctx, gL);
    const dR = new Deck(ctx, gR);

    const sampler = ctx.createGain();
    sampler.connect(master);

    // Record tap on the master bus (post-limiter so recordings do not clip).
    const recDest = ctx.createMediaStreamDestination();
    limiter.connect(recDest);
    recorderRef.current = { dest: recDest, recorder: null, chunks: [], startAt: 0 };

    ctxRef.current = ctx;
    masterRef.current = master;
    decksRef.current = [dL, dR];
    gainsRef.current = [gL, gR];
    samplerRef.current = sampler;

    automixRef.current = new AutoMix(
      ctx,
      [dL, dR],
      [gL, gR],
      (v) => callbacksRef.current.onCross?.(v),
      (info) => callbacksRef.current.onAutoMixInfo?.(info),
      (done) => callbacksRef.current.onAutoMixDone?.(done),
      (idx, band, val) => callbacksRef.current.onAutoMixEq?.(idx, band, val),
      (p) => callbacksRef.current.onAutoMixProgress?.(p)
    );

    midiRef.current = new MidiManager(
      (action, value) => callbacksRef.current.onMidiAction?.(action, value),
      (s) => callbacksRef.current.onMidiStatus?.(s)
    );
    midiRef.current.map = { ...DEFAULT_MAP };

    callbacksRef.current.onReady?.(true);
    return { ctx, decks: [dL, dR], gains: [gL, gR], automix: automixRef.current };
  }, []);

  return {
    ctxRef,
    masterRef,
    decksRef,
    gainsRef,
    samplerRef,
    meterTapRef,
    recorderRef,
    automixRef,
    midiRef,
    initAudio,
    applyCross,
  };
}
