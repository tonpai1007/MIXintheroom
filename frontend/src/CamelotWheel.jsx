import React from "react";
import { isCompatible } from "./camelot.js";

const CX = 100;
const CY = 100;

function pt(r, deg) {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

function wedge(r1, r2, a1, a2) {
  const [x1, y1] = pt(r2, a1);
  const [x2, y2] = pt(r2, a2);
  const [x3, y3] = pt(r1, a2);
  const [x4, y4] = pt(r1, a1);
  return `M${x1} ${y1} A${r2} ${r2} 0 0 1 ${x2} ${y2} L${x3} ${y3} A${r1} ${r1} 0 0 0 ${x4} ${y4} Z`;
}

const RINGS = {
  B: { r1: 62, r2: 86, label: 74 },
  A: { r1: 37, r2: 61, label: 49 },
};

function CamelotWheel({ current, selected, bpm, onPick }) {
  const target = selected || current;
  const wedges = [];

  for (const letter of ["A", "B"]) {
    const ring = RINGS[letter];
    for (let n = 1; n <= 12; n++) {
      const code = `${n}${letter}`;
      const a1 = -90 + (n - 1) * 30 + 1.4;
      const a2 = -90 + n * 30 - 1.4;
      const [lx, ly] = pt(ring.label, (a1 + a2) / 2);
      const classes = [
        "cw-seg",
        letter === "A" ? "cw-a" : "cw-b",
        target === code ? "active" : "",
        target && target !== code && isCompatible(target, code) ? "compat" : "",
        current === code ? "current" : "",
      ].filter(Boolean).join(" ");

      wedges.push(
        <g key={code}>
          <path
            d={wedge(ring.r1, ring.r2, a1, a2)}
            className={classes}
            role="button"
            tabIndex={0}
            aria-label={`Mix in ${code}`}
            onClick={() => onPick?.(code)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPick?.(code);
              }
            }}
          >
            <title>{code}</title>
          </path>
          <text x={lx} y={ly} className="cw-label" textAnchor="middle" dominantBaseline="middle">
            {code}
          </text>
        </g>
      );
    }
  }

  return (
    <svg
      className="camelot-wheel"
      viewBox="0 0 200 200"
      role="img"
      aria-label={target ? `Camelot wheel, selected ${target}` : "Camelot wheel"}
    >
      {wedges}
      <circle cx={CX} cy={CY} r={33} className="cw-hub" />
      <text x={CX} y={CY - 6} className="cw-hub-key" textAnchor="middle">
        {target || "--"}
      </text>
      <text x={CX} y={CY + 12} className="cw-hub-sub" textAnchor="middle">
        {bpm ? `${Math.round(bpm)} BPM` : "NO DECK"}
      </text>
    </svg>
  );
}

export default React.memo(CamelotWheel);
