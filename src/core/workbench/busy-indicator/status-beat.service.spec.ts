import { DestroyRef } from "@angular/core";
import type { StatusIndicator } from "@cogno/shared/ui";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BusyIndicatorRegistration, BusyIndicatorService } from "./busy-indicator.service";
import { StatusBeatService } from "./status-beat.service";

const WORKING_AGENT: StatusIndicator = { motif: "face", mood: "busy" };
const ASKING_AGENT: StatusIndicator = { motif: "face", mood: "asking" };
const IDLE_AGENT: StatusIndicator = { motif: "face", mood: "calm" };
const RUNNING_COMMAND: StatusIndicator = { motif: "equalizer", mood: "busy" };

describe("StatusBeatService", () => {
  let lessMotion: { matches: boolean; changed?: () => void };
  let hidden: boolean;
  let registrations$: BehaviorSubject<BusyIndicatorRegistration[]>;
  let destroy: () => void;

  const classes = () => Array.from(document.documentElement.classList);

  function show(...indicators: StatusIndicator[]): void {
    registrations$.next(
      indicators.map((indicator, index) => ({
        registrationId: `r${index}`,
        terminalId: `t${index}`,
        indicator,
        priority: 1,
      })),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    lessMotion = { matches: false };
    hidden = false;
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return lessMotion.matches;
      },
      addEventListener: (_: string, listener: () => void) => {
        lessMotion.changed = listener;
      },
      removeEventListener: () => {
        lessMotion.changed = undefined;
      },
    }));
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    registrations$ = new BehaviorSubject<BusyIndicatorRegistration[]>([]);
    const onDestroy: (() => void)[] = [];
    destroy = () => {
      for (const callback of onDestroy.splice(0)) callback();
    };
    const destroyRef = {
      destroyed: false,
      onDestroy: (callback: () => void) => {
        onDestroy.push(callback);
        return () => {};
      },
    } as DestroyRef;
    new StatusBeatService({ all$: registrations$ } as unknown as BusyIndicatorService, destroyRef);
  });

  afterEach(() => {
    destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("keeps no beat while no indicator that moves is shown", () => {
    show(IDLE_AGENT);

    expect(vi.getTimerCount()).toBe(0);
    expect(classes()).toEqual([]);
  });

  it("sets the class of a beat an indicator moves to and takes it off again, in its rhythm", () => {
    show(WORKING_AGENT);
    expect(classes()).toEqual([]);

    vi.advanceTimersByTime(450);
    expect(classes()).toEqual(["beat-read"]);

    vi.advanceTimersByTime(1400);
    expect(classes()).toEqual([]);
  });

  it("keeps each beat for itself and goes on with one while another comes and goes", () => {
    show(WORKING_AGENT);
    vi.advanceTimersByTime(450);

    show(WORKING_AGENT, ASKING_AGENT);
    expect(classes()).toEqual(["beat-read"]);
    expect(vi.getTimerCount()).toBe(2);

    show(ASKING_AGENT);
    expect(classes()).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(2600);
    expect(classes()).toEqual(["beat-nudge"]);
  });

  it("keeps no beat for an indicator that another one on its terminal hides", () => {
    registrations$.next([
      { registrationId: "command", terminalId: "t1", indicator: RUNNING_COMMAND, priority: 2 },
      { registrationId: "agent", terminalId: "t1", indicator: IDLE_AGENT, priority: 25 },
    ]);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("rests while nobody sees the window and goes on when it shows again", () => {
    show(WORKING_AGENT);
    vi.advanceTimersByTime(450);

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(classes()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(450);
    expect(classes()).toEqual(["beat-read"]);
  });

  it("rests while the user wants less motion", () => {
    lessMotion.matches = true;
    show(WORKING_AGENT);
    expect(vi.getTimerCount()).toBe(0);

    lessMotion.matches = false;
    lessMotion.changed?.();
    vi.advanceTimersByTime(450);
    expect(classes()).toEqual(["beat-read"]);
  });

  it("leaves no timer and no class behind", () => {
    show(WORKING_AGENT);
    vi.advanceTimersByTime(450);

    destroy();

    expect(classes()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
