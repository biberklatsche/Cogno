import {
  ChangeDetectionStrategy,
  Component,
  effect,
  input,
  linkedSignal,
  OnDestroy,
} from "@angular/core";

/**
 * What a status indicator shows: the face, the head from the logo, for an agent;
 * the equalizer for a running command.
 */
export type StatusIndicator =
  | {
      readonly motif: "face";
      readonly mood: "calm" | "busy" | "asking" | "failed" | "happy";
    }
  | { readonly motif: "equalizer"; readonly mood: "calm" | "busy" };

const FADE_MS = 150;

type Layer = {
  readonly id: number;
  readonly indicator: StatusIndicator;
  readonly leaving: boolean;
};

let nextLayerId = 0;

/**
 * The layers after the indicator changed: the same motif changes its mood in
 * place; another motif, or none, sends the current layer leaving.
 */
function nextLayers(
  layers: readonly Layer[],
  indicator: StatusIndicator | undefined,
): readonly Layer[] {
  const current = layers.find((layer) => !layer.leaving);
  if (current && indicator && current.indicator.motif === indicator.motif) {
    if (current.indicator.mood === indicator.mood) return layers;
    return layers.map((layer) => (layer === current ? { ...layer, indicator } : layer));
  }
  if (!current && !indicator) return layers;
  const next = layers.map((layer) => (layer === current ? { ...layer, leaving: true } : layer));
  return indicator ? [...next, { id: nextLayerId++, indicator, leaving: false }] : next;
}

/**
 * The small status of a tab, a pane or an agent. A change of motif
 * cross-fades; a change of mood switches the look in place; no indicator
 * fades out. Sized by the host, 14px unless the consumer says otherwise.
 */
@Component({
  selector: "app-status-indicator",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (layer of layers(); track layer.id) {
      @if (layer.indicator.motif === "face") {
        <div
          class="layer face"
          [class]="layer.indicator.mood"
          [class.leaving]="layer.leaving"
          aria-hidden="true"
        >
          <div class="tilt">
            <div class="antenna">
              <svg viewBox="66 34 290 310">
                <path
                  d="M232 104 L245 82"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="28"
                  stroke-linecap="round"
                />
                <circle cx="252" cy="69" r="24" fill="currentColor" />
              </svg>
            </div>
            <div class="head">
              <div class="eyes">
                <svg viewBox="66 34 290 310">
                  <path
                    fill="currentColor"
                    fill-rule="evenodd"
                    d="M8 34 H414 V344 H8 Z M122 222 a33 33 0 1 0 66 0 a33 33 0 1 0 -66 0 Z M232 222 a33 33 0 1 0 66 0 a33 33 0 1 0 -66 0 Z"
                  />
                </svg>
              </div>
              <svg class="arcs" viewBox="66 34 290 310">
                <path
                  fill="currentColor"
                  fill-rule="evenodd"
                  d="M66 34 H356 V344 H66 Z M122 222 a33 33 0 0 1 66 0 Z M232 222 a33 33 0 0 1 66 0 Z"
                />
              </svg>
              <svg class="crossed" viewBox="66 34 290 310">
                <defs>
                  <mask
                    [attr.id]="'status-face-' + layer.id"
                    maskUnits="userSpaceOnUse"
                    x="66"
                    y="34"
                    width="290"
                    height="310"
                  >
                    <rect x="66" y="34" width="290" height="310" fill="#fff" />
                    <path
                      d="M131 198 L179 246 M179 198 L131 246 M241 198 L289 246 M289 198 L241 246"
                      fill="none"
                      stroke="#000"
                      stroke-width="30"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </mask>
                </defs>
                <rect
                  x="66"
                  y="34"
                  width="290"
                  height="310"
                  fill="currentColor"
                  [attr.mask]="'url(#status-face-' + layer.id + ')'"
                />
              </svg>
            </div>
          </div>
        </div>
      } @else {
        <div
          class="layer equalizer"
          [class]="layer.indicator.mood"
          [class.leaving]="layer.leaving"
          aria-hidden="true"
        >
          <span class="bar"></span>
          <span class="bar"></span>
          <span class="bar"></span>
          <span class="bar"></span>
          <span class="bar"></span>
        </div>
      }
    }
  `,
  styles: `
    :host {
      display: inline-block;
      vertical-align: middle;
      position: relative;
      flex-shrink: 0;
      width: 14px;
      height: 14px;
    }

    .layer {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      overflow: visible;
      animation: layer-in ${FADE_MS}ms ease-out;
    }
    /* An animation, not a transition: a layer that leaves while still fading in must not wait for that. */
    .layer.leaving {
      opacity: 0;
      animation: layer-out ${FADE_MS}ms ease-out;
    }
    @keyframes layer-in {
      from {
        opacity: 0;
      }
    }
    @keyframes layer-out {
      from {
        opacity: 1;
      }
    }

    /* The head is a still outline that clips what is inside it: a cover in the head's colour
       with the eyes as its holes, and one more cover each for the arcs and the crosses, shown
       by opacity. Parts move by transform alone; no animated SVG geometry or masks. Lengths
       refer to the 290 x 310 drawing. */
    .face {
      display: flex;
      justify-content: center;
    }
    .tilt {
      position: relative;
      height: 100%;
      aspect-ratio: 290 / 310;
      transform-origin: 47.72% 48.46%;
    }
    .tilt svg,
    .antenna,
    .head,
    .eyes {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      overflow: visible;
    }
    .head {
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='66 34 290 310' preserveAspectRatio='none'%3E%3Cpath d='M84 226C76 150 146 90 226 94C308 98 336 166 322 238C308 306 236 330 170 322C112 314 90 284 84 226Z'/%3E%3C/svg%3E")
        center / 100% 100% no-repeat;
    }
    .arcs,
    .crossed {
      opacity: 0;
    }

    /* Antenna: slanted as in the logo, turning about its foot on the head. */
    .antenna {
      transform-origin: 57.241% 22.581%;
    }
    /* Each mood is told apart three ways: by its colour, by a pose of its own that holds as a
       still, and by whether it moves. What moves has a second pose it glides into on a beat
       (status-beats.ts); nothing here runs an animation while it stands. Where the colours
       of the moods would not show - on a surface that has one of them -, the consumer sets
       --status-indicator-color and every mood takes that. */
    .face.busy {
      color: var(--status-indicator-color, var(--color-info));
    }
    .face.asking {
      color: var(--status-indicator-color, var(--color-warning));
    }
    .face.failed {
      color: var(--status-indicator-color, var(--color-error));
    }
    .face.happy {
      color: var(--status-indicator-color, var(--color-success));
    }

    /* Busy: looks down at its work, antenna to the left. */
    .face.busy .eyes {
      transform: translate(-6%, 4%);
      transition: transform 180ms ease-in-out;
    }
    .face.busy .antenna {
      transform: rotate(-58deg);
    }

    /* Asking: head tilted, looking up, antenna raised. */
    .face.asking .tilt {
      transform: rotate(-16deg);
    }
    .face.asking .eyes {
      transform: translate(2%, -6%);
    }
    .face.asking .antenna {
      transform: rotate(-30deg);
    }

    /* Failed: knocked over, eyes crossed. */
    .face.failed .tilt {
      transform: rotate(78deg);
    }
    .face.failed .crossed {
      opacity: 1;
    }

    /* Happy: eyes closed to two arcs. */
    .face.happy .arcs {
      opacity: 1;
    }
    .face.failed .eyes,
    .face.happy .eyes {
      opacity: 0;
    }

    /* What moves: busy reads - only its eyes go, slowly along the line to the right and
       quickly back to its start; asking waves its antenna. */
    :host-context(.beat-read) .face.busy .eyes {
      transform: translate(6%, 4%);
      transition: transform 750ms ease-in-out;
    }
    .face.asking .antenna {
      transition: transform 220ms ease-in-out;
    }
    :host-context(.beat-nudge) .face.asking .antenna {
      transform: rotate(-72deg);
    }

    /* Equalizer: five bars. Busy, they stand high and glide on two beats, so the figure does
       not look like a loop; calm - the command runs but has been quiet for a while - they
       stand low and the wave turns over slowly. */
    .equalizer {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      box-sizing: border-box;
      padding-block: 7%;
    }
    .equalizer .bar {
      width: 14%;
      height: 100%;
      border-radius: 1px;
      background: currentColor;
      transform-origin: center bottom;
    }
    .equalizer.busy .bar {
      transition: transform 320ms ease-in-out;
    }
    .equalizer.calm .bar {
      transition: transform 1400ms ease-in-out;
    }
    .equalizer.busy .bar:nth-child(1) { transform: scaleY(0.35); }
    .equalizer.busy .bar:nth-child(2) { transform: scaleY(0.9); }
    .equalizer.busy .bar:nth-child(3) { transform: scaleY(0.5); }
    .equalizer.busy .bar:nth-child(4) { transform: scaleY(1); }
    .equalizer.busy .bar:nth-child(5) { transform: scaleY(0.45); }
    :host-context(.beat-steady) .equalizer.busy .bar:nth-child(1) { transform: scaleY(0.85); }
    :host-context(.beat-amble) .equalizer.busy .bar:nth-child(2) { transform: scaleY(0.4); }
    :host-context(.beat-steady) .equalizer.busy .bar:nth-child(3) { transform: scaleY(0.2); }
    :host-context(.beat-amble) .equalizer.busy .bar:nth-child(4) { transform: scaleY(0.55); }
    :host-context(.beat-steady) .equalizer.busy .bar:nth-child(5) { transform: scaleY(0.95); }

    .equalizer.calm .bar:nth-child(odd) { transform: scaleY(0.14); }
    .equalizer.calm .bar:nth-child(even) { transform: scaleY(0.34); }
    :host-context(.beat-drift) .equalizer.calm .bar:nth-child(odd) { transform: scaleY(0.34); }
    :host-context(.beat-drift) .equalizer.calm .bar:nth-child(even) { transform: scaleY(0.14); }

    /* Less motion: the beats rest, so every mood stands in its pose; what is left to stop is
       the fade of a layer and the glide back into the pose. */
    @media (prefers-reduced-motion: reduce) {
      .layer,
      .layer * {
        animation: none !important;
        transition: none !important;
      }
    }
  `,
})
export class StatusIndicatorComponent implements OnDestroy {
  /** What to show; none fades the indicator out. */
  indicator = input<StatusIndicator | undefined>(undefined);

  protected readonly layers = linkedSignal<StatusIndicator | undefined, readonly Layer[]>({
    source: this.indicator,
    computation: (indicator, previous) => nextLayers(previous?.value ?? [], indicator),
  });

  /** The removal of each leaving layer, due FADE_MS after it started leaving. */
  private readonly fadeOuts = new Map<number, ReturnType<typeof setTimeout>>();

  constructor() {
    effect(() => {
      for (const layer of this.layers()) {
        if (!layer.leaving || this.fadeOuts.has(layer.id)) continue;
        const timer = setTimeout(() => {
          this.fadeOuts.delete(layer.id);
          this.layers.update((layers) => layers.filter((other) => other.id !== layer.id));
        }, FADE_MS);
        this.fadeOuts.set(layer.id, timer);
      }
    });
  }

  ngOnDestroy(): void {
    for (const timer of this.fadeOuts.values()) clearTimeout(timer);
  }
}
