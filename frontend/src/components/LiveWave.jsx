import React, { useEffect, useState } from "react";
import Waveform from "./Waveform.jsx";

export default function LiveWave({ deck, peaks, duration, beats, sections, marks, onSeek, label, disabled, children }) {
  const [, tick] = useState(0);
  // Poll only while audio is actually moving. A paused deck costs nothing.
  useEffect(() => {
    if (!deck.playing) return;
    const id = setInterval(() => tick((x) => x + 1), 66);
    return () => clearInterval(id);
  }, [deck.playing]);
  const pos = deck.position();
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return (
    <>
      <div className="wave-wrap">
        <Waveform peaks={peaks} position={pos} duration={duration} beats={beats} sections={sections} marks={marks} onSeek={onSeek} label={label} disabled={disabled} />
        {children}
      </div>
      <div className="time">{fmt(pos)} / {fmt(duration)}</div>
    </>
  );
}
