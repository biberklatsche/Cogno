import type { StatusIndicator } from "./status-indicator.component";

/**
 * How the status indicators move - all of them, in this one way.
 *
 * An indicator never runs an animation that does not end: it has the compositor
 * draw every frame for as long as it is shown, whatever it shows. (One that
 * plays once and ends, as the fade of a layer, is fine.) It holds a pose and glides
 * into another on a beat - a transition on `transform`, shorter than the beat, so
 * it stands still again before the next one. Only the glide is drawn. A beat is a class on the document's
 * root - `beat-<name>` -, set for `on` ms and taken off for `off` ms by the one
 * who keeps the beats for the window; the indicator only reads it in
 * its CSS. Beats are kept only while an indicator that moves to them is shown,
 * and not at all while the window is hidden or the user wants less motion.
 *
 * To let a mood move:
 * 1. Give it its pose in the indicator's CSS. That is its still, too.
 * 2. Give it its other pose under `:host-context(.beat-...)`, and each pose the
 *    transition that leads into it. Parts on different beats make a figure that
 *    does not look like a loop.
 * 3. Name the beats it moves to in `BEATS_OF`; without that nobody keeps them.
 * A tempo that is missing is a new line in `STATUS_BEATS`.
 */
export const STATUS_BEATS = {
  read: { off: 450, on: 1400 },
  nudge: { off: 2600, on: 300 },
  steady: { off: 1000, on: 1000 },
  amble: { off: 1200, on: 1200 },
  drift: { off: 2250, on: 2250 },
} as const;

export type StatusBeatName = keyof typeof STATUS_BEATS;

/** The class that is on the document's root while the beat is on. */
export const statusBeatClass = (name: StatusBeatName) => `beat-${name}`;

const BEATS_OF: Record<
  StatusIndicator["motif"],
  Partial<Record<StatusIndicator["mood"], readonly StatusBeatName[]>>
> = {
  face: { busy: ["read"], asking: ["nudge"] },
  equalizer: { busy: ["steady", "amble"], calm: ["drift"] },
};

/** The beats `indicator` moves to; none for one that stands still. */
export function statusBeatsOf(indicator: StatusIndicator): readonly StatusBeatName[] {
  return BEATS_OF[indicator.motif][indicator.mood] ?? [];
}
