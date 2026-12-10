import { describe, expect, it } from "vitest";
import { statusBeatClass, statusBeatsOf } from "./status-beats";
import type { StatusIndicator } from "./status-indicator.component";
import styles from "./status-indicator.component.ts?raw";

/** Every use of a beat in the indicator's CSS: the beat's class, and the motif and mood it moves. */
const uses = Array.from(
  styles.matchAll(/:host-context\(\.(beat-[a-z-]+)\) \.(face|equalizer)\.([a-z]+)/g),
  ([, className, motif, mood]) => ({ className, indicator: { motif, mood } as StatusIndicator }),
);

/**
 * Pins the one way the indicators move (status-beats.ts): no animation that
 * does not end, and CSS and table name the same beats for every mood.
 */
describe("status beats", () => {
  it("has no animation in the indicator that does not end", () => {
    expect(styles).not.toMatch(/infinite/);
  });

  it("reads every use of a beat in the indicator's CSS", () => {
    expect(uses.length).toBeGreaterThan(0);
    expect(uses).toHaveLength(styles.match(/\.beat-/g)?.length ?? 0);
  });

  it("names for every mood exactly the beats its CSS moves to", () => {
    const moods: StatusIndicator[] = [
      { motif: "face", mood: "calm" },
      { motif: "face", mood: "busy" },
      { motif: "face", mood: "asking" },
      { motif: "face", mood: "failed" },
      { motif: "face", mood: "happy" },
      { motif: "equalizer", mood: "calm" },
      { motif: "equalizer", mood: "busy" },
    ];
    for (const indicator of moods) {
      const used = uses
        .filter(
          (use) => use.indicator.motif === indicator.motif && use.indicator.mood === indicator.mood,
        )
        .map((use) => use.className);
      const named = statusBeatsOf(indicator).map(statusBeatClass);
      expect(new Set(named), `${indicator.motif}.${indicator.mood}`).toEqual(new Set(used));
    }
  });
});
