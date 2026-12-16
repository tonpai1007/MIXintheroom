import { describe, expect, it } from "vitest";
import { autoCues, mixPoints, sectionAt } from "../sections.js";

const part = (start, end, label) => ({ start, end, label });
const song = [
  part(0, 30, "intro"), part(30, 45, "build"), part(45, 90, "drop"),
  part(90, 120, "breakdown"), part(120, 165, "drop"), part(165, 190, "outro"),
];

describe("sectionAt", () => {
  it("names the part under the playhead", () => {
    expect(sectionAt(song, 50).label).toBe("drop");
    expect(sectionAt(song, 30).label).toBe("build");
    expect(sectionAt(song, -1)).toBeNull();
    expect(sectionAt(null, 5)).toBeNull();
  });
});

describe("autoCues", () => {
  it("puts a pad on every part after the opening, in song order", () => {
    expect(autoCues(song)).toEqual({ 0: 30, 1: 45, 2: 90, 3: 120, 4: 165 });
  });

  it("keeps drops, builds and breakdowns when there are more parts than pads", () => {
    const cues = Object.values(autoCues(song, 3));
    expect(cues).toEqual([30, 45, 120]);
  });

  it("gives nothing for a track with one part or none", () => {
    expect(autoCues([part(0, 100, "groove")])).toEqual({});
    expect(autoCues(null)).toEqual({});
  });
});

describe("mixPoints", () => {
  const next = { sections: [part(0, 32, "intro"), part(32, 80, "drop")], rate: 1, camelot: "9A" };

  it("suggests the outro, and the moment that lands the next drop on it", () => {
    const p = mixPoints({ lead: { sections: song, pos: 10, rate: 1, camelot: "8A" }, next });
    expect(p.blendAt).toBe(165);
    expect(p.dropAt).toBe(133);
    expect(p.keys).toBe("match");
  });

  it("accounts for each deck's tempo", () => {
    // The next deck plays at double speed, so its drop arrives in 16 real
    // seconds; the lead at 1.25x covers 20 of its own seconds meanwhile.
    const p = mixPoints({ lead: { sections: song, pos: 0, rate: 1.25 }, next: { ...next, rate: 2 } });
    expect(p.dropAt).toBeCloseTo(145);
  });

  it("drops suggestions the lead has already played past", () => {
    const p = mixPoints({ lead: { sections: song, pos: 150, rate: 1 }, next });
    expect(p.blendAt).toBe(165);
    expect(p.dropAt).toBeNull();
    const late = mixPoints({ lead: { sections: song, pos: 170, rate: 1 }, next });
    expect(late.blendAt).toBeNull();
  });

  it("warns about a key clash and stays quiet on unknown keys", () => {
    expect(mixPoints({ lead: { sections: song, camelot: "8A" }, next: { ...next, camelot: "3B" } }).keys).toBe("clash");
    expect(mixPoints({ lead: { sections: song }, next }).keys).toBeNull();
  });

  it("aims for a drop the next track builds to, not one it opens on", () => {
    const opensOnDrop = { sections: [part(0, 40, "drop"), part(40, 60, "breakdown"), part(60, 99, "drop")] };
    const p = mixPoints({ lead: { sections: song, pos: 0 }, next: opensOnDrop });
    expect(p.dropAt).toBe(105);
    expect(p.dropLabel).toBe(60);
  });

  it("falls back to the last part when there is no outro", () => {
    const p = mixPoints({ lead: { sections: song.slice(0, 5), pos: 0 }, next: { sections: [] } });
    expect(p.blendAt).toBe(120);
    expect(p.dropAt).toBeNull();
  });
});
