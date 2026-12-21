import React, { useEffect, useState } from "react";
import { sectionAt } from "../sections.js";
import Waveform from "./Waveform.jsx";

const SECTION_SHORT = {
  intro: "INTRO",
  build: "BUILD",
  drop: "DROP",
  breakdown: "BRK",
  groove: "GRV",
  outro: "OUTRO",
};

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export default function LiveWave({ deck, peaks, duration, beats, sections, marks, onSeek, label, disabled, children }) {
  const [, tick] = useState(0);
  // Poll only while audio is actually moving. A paused deck costs nothing.
  useEffect(() => {
    if (!deck.playing) return;
    const id = setInterval(() => tick((x) => x + 1), 66);
    return () => clearInterval(id);
  }, [deck.playing]);
  const pos = deck.position();
  const activePart = sectionAt(sections, pos);
  const partLabel = activePart ? (SECTION_SHORT[activePart.label] || activePart.label.toUpperCase()) : null;
  return (
    <>
      <div className="wave-wrap">
        <Waveform peaks={peaks} position={pos} duration={duration} beats={beats} sections={sections} marks={marks} onSeek={onSeek} label={label} disabled={disabled} />
        {children}
      </div>
      <div className="time">
        <span>{fmt(pos)} / {fmt(duration)}</span>
        {partLabel && <span className="time-part" data-part={activePart.label}>{partLabel}</span>}
      </div>
    </>
  );
}
