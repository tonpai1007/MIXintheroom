import { useEffect } from "react";

const PAD_KEYS = ["q", "w", "e", "r", "a", "s", "d", "f"];

export function useKeyboardControls({
  decksRef,
  activeDeck,
  setActiveDeck,
  setHelpOpen,
  setFocusMode,
  setCues,
  setDeckState,
  latestRef,
  loadState,
  patchState,
}) {
  useEffect(() => {
    const resolveTarget = (decks) => {
      if (decks[activeDeck]?.buffer) return activeDeck;
      const other = 1 - activeDeck;
      if (decks[other]?.buffer) return other;
      return activeDeck;
    };

    const onKey = (e) => {
      if (e.key === "Escape") {
        setHelpOpen((open) => {
          if (open) return false;
          setFocusMode(false);
          return false;
        });
        return;
      }
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "?") {
        e.preventDefault();
        setHelpOpen((v) => !v);
        return;
      }
      const decks = decksRef.current;
      if (!decks) return;

      const targetIdx = resolveTarget(decks);
      const targetDeck = decks[targetIdx];

      if (e.code === "Space") {
        e.preventDefault();
        targetDeck.toggle();
        setDeckState((x) => x + 1);
        return;
      }
      if (e.key === "x" || e.key === "X") {
        e.preventDefault();
        setActiveDeck((d) => 1 - d);
        return;
      }
      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        latestRef.current?.startAutoMix?.();
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (!targetDeck?.buffer) return;
        e.preventDefault();
        targetDeck.seek(targetDeck.position() + (e.key === "ArrowRight" ? 5 : -5));
        setDeckState((x) => x + 1);
        return;
      }
      if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        targetDeck.beatJump(e.key === "]" ? 4 : -4);
        setDeckState((x) => x + 1);
        return;
      }

      const digitMatch = /^Digit([0-9])$/.exec(e.code);
      if (digitMatch && targetDeck?.buffer) {
        e.preventDefault();
        const n = parseInt(digitMatch[1], 10);
        if (n === 0) {
          targetDeck.seek(0);
          setDeckState((x) => x + 1);
          return;
        }
        if (n === 9) {
          targetDeck.seek(targetDeck.duration * 0.9);
          setDeckState((x) => x + 1);
          return;
        }
        const cueIdx = n - 1;
        if (e.shiftKey) {
          const pos = targetDeck.position();
          const curCues = { ...(latestRef.current?.cues?.[targetIdx] || {}), [cueIdx]: pos };
          setCues((prev) => prev.map((c, j) => (j === targetIdx ? curCues : c)));
          if (targetDeck.trackId) {
            patchState({ cuesByTrack: { ...loadState().cuesByTrack, [targetDeck.trackId]: curCues } });
          }
          setDeckState((x) => x + 1);
          return;
        }
        const cueTime = latestRef.current?.cues?.[targetIdx]?.[cueIdx];
        targetDeck.seek(cueTime != null ? cueTime : (n / 10) * targetDeck.duration);
        setDeckState((x) => x + 1);
        return;
      }

      const padIdx = PAD_KEYS.indexOf((e.key || "").toLowerCase());
      if (padIdx >= 0 && !e.repeat) {
        e.preventDefault();
        latestRef.current?.triggerPad?.(padIdx);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeDeck, decksRef, latestRef, loadState, patchState, setActiveDeck, setCues, setDeckState, setFocusMode, setHelpOpen]);
}
