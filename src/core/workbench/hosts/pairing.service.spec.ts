import type { PairingState } from "@cogno/core/api/pairing-port";
import { HostError, type Pairing, type PairingStateContract } from "@cogno/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PairingService } from "./pairing.service";

const NO_HOST = new HostError("pairingOff", "This machine's Cogno host could not be opened");

function stateOf(overrides: Partial<PairingStateContract> = {}): PairingStateContract {
  return {
    invitation: null,
    machines: [],
    closesInMs: null,
    nearby: [],
    ...overrides,
  };
}

/** Lets what was answered arrive. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
}

describe("PairingService", () => {
  let changed: () => void;
  let asked: (asked: { id: number; name: string }) => void;
  let requested: (request: { id: number; name: string; check: string }) => void;
  let ended: (id: number) => void;
  let pairing: {
    [K in "state" | "enable" | "disable" | "pair" | "answer" | "setOpen"]: ReturnType<typeof vi.fn>;
  };
  let service: PairingService;
  let states: PairingState[];

  function create(): void {
    service = new PairingService(
      {
        ...pairing,
        onChanged: vi.fn((listener) => {
          changed = listener;
          return Promise.resolve(() => undefined);
        }),
        onAsked: vi.fn((listener) => {
          asked = listener;
          return Promise.resolve(() => undefined);
        }),
        onRequest: vi.fn((listener) => {
          requested = listener;
          return Promise.resolve(() => undefined);
        }),
        onRequestEnded: vi.fn((listener) => {
          ended = listener;
          return Promise.resolve(() => undefined);
        }),
      } as unknown as Pairing,
      { onDestroy: vi.fn() } as never,
    );
    states = [];
    service.state$.subscribe((state) => states.push(state));
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    pairing = {
      state: vi.fn().mockResolvedValue(stateOf()),
      enable: vi.fn().mockResolvedValue(undefined),
      disable: vi.fn().mockResolvedValue(undefined),
      pair: vi.fn().mockResolvedValue({ name: "laptop", endpointId: "abc" }),
      answer: vi.fn().mockResolvedValue(undefined),
      setOpen: vi.fn().mockResolvedValue(undefined),
    };
  });

  afterEach(() => vi.useRealTimers());

  it("calls another Cogno's machine as the user does, whatever it calls itself today", async () => {
    pairing.state.mockResolvedValue(stateOf({ machines: [{ name: "Mac", endpointId: "mac-id" }] }));
    create();
    await settled();
    const said = (machine: string | null) => ({ name: "MacBook-Air.local", machine });

    // At a shell of this machine it is another one; at its own, the host's.
    expect(service.nameOfCogno(said("mac-id"), undefined)).toBe("Mac");
    expect(service.nameOfCogno(said(null), "mac-id")).toBe("Mac");
    // One that is not paired here, and another Cogno of this machine.
    expect(service.nameOfCogno(said("tablet-id"), "mac-id")).toBe("MacBook-Air.local");
    expect(service.nameOfCogno(said(null), undefined)).toBe("MacBook-Air.local");
    expect(service.nameOfCogno({ name: null, machine: null }, undefined)).toBeUndefined();
  });

  it("passes on what another machine asks, and the answer to it", async () => {
    create();
    const requests: { id: number; name: string; check?: string }[] = [];
    const over: number[] = [];
    service.requests$.subscribe(({ id, name, check, answer }) => {
      requests.push({ id, name, check });
      answer(check !== undefined);
    });
    service.requestEnded$.subscribe((id) => over.push(id));
    // Over already: an answer nobody waits for is no failure.
    pairing.answer.mockRejectedValueOnce(new Error("over"));

    asked({ id: 7, name: "laptop" });
    requested({ id: 7, name: "laptop", check: "123456" });
    ended(7);
    await settled();

    expect(requests).toEqual([
      { id: 7, name: "laptop", check: undefined },
      { id: 7, name: "laptop", check: "123456" },
    ]);
    expect(pairing.answer.mock.calls).toEqual([
      [7, null, false],
      [7, "123456", true],
    ]);
    expect(over).toEqual([7]);
  });

  it("says nothing until pairing answered, then reads again whenever it changed", async () => {
    create();
    expect(states).toEqual([]);

    await settled();
    expect(states.at(-1)).toEqual({
      available: true,
      nearby: [],
      invitation: undefined,
    });

    pairing.state.mockResolvedValue(
      stateOf({
        machines: [{ name: "laptop", endpointId: "abc" }],
        closesInMs: 300_000,
        nearby: [{ id: "def", name: "office" }],
      }),
    );
    changed();
    await settled();

    expect(states.at(-1)).toEqual({
      available: true,
      openUntil: expect.any(Number),
      nearby: [{ id: "def", name: "office" }],
      invitation: undefined,
    });
    expect(service.machines.map(({ name }) => name)).toEqual(["laptop"]);
  });

  it("says why pairing does not work, and knows no paired machines then", async () => {
    pairing.state.mockRejectedValue(NO_HOST);
    create();
    await settled();

    expect(states.at(-1)).toEqual({
      available: false,
      reason: "This machine's Cogno host could not be opened",
    });
    expect(service.machines).toEqual([]);
  });

  it("takes only the newest answer, also when an older one comes last", async () => {
    let answerFirst!: (state: PairingStateContract) => void;
    pairing.state.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    create();
    pairing.state.mockResolvedValue(stateOf({ machines: [{ name: "new", endpointId: "b" }] }));
    changed();
    await settled();

    answerFirst(stateOf({ machines: [{ name: "old", endpointId: "a" }] }));
    await settled();

    expect(service.machines.map(({ name }) => name)).toEqual(["new"]);
  });

  it("switches pairing on with the relay it is given, or without one", async () => {
    create();

    await service.enable("https://relay.example");
    expect(pairing.enable).toHaveBeenLastCalledWith("https://relay.example");

    // The app starts the endpoint again, for the local network only.
    await service.enable(null);
    expect(pairing.disable).not.toHaveBeenCalled();
    expect(pairing.enable).toHaveBeenLastCalledWith(null);
  });

  it("hands on the invitation the app offers, and none where it offers none", async () => {
    pairing.state.mockResolvedValue(stateOf({ invitation: "abc" }));
    create();
    await settled();
    expect(states.at(-1)).toMatchObject({ invitation: "abc" });

    pairing.state.mockResolvedValue(stateOf());
    changed();
    await settled();
    expect(states.at(-1)).toMatchObject({ invitation: undefined });
  });

  it("shows a failure to switch pairing on until it is switched off", async () => {
    create();
    await settled();

    pairing.enable.mockRejectedValue(new HostError("internal", "Could not bind"));
    await expect(service.enable(null)).resolves.toBeUndefined();
    expect(states.at(-1)).toEqual({ available: false, reason: "Could not bind" });

    await service.disable();
    expect(states.at(-1)).toMatchObject({ available: true });
  });

  it("pairs with a machine nearby, handing the check number and the user's answer on", async () => {
    create();
    pairing.pair.mockImplementation(async (_id: string, onRequest) => {
      onRequest({ id: 7, name: "laptop", check: "123456", isServer: true });
      return { name: "laptop", endpointId: "abc" };
    });
    const checks: [string, boolean][] = [];

    const paired = service.pair("abc", (check) => {
      checks.push([check.check, check.isServer]);
      check.answer(true);
    });

    await expect(paired).resolves.toBe("laptop");
    expect(checks).toEqual([["123456", true]]);
    expect(pairing.answer).toHaveBeenCalledWith(7, "123456", true);
  });

  it("opens and closes pairing", async () => {
    create();

    await service.setOpen(true);

    expect(pairing.setOpen).toHaveBeenCalledWith(true);
  });
});
