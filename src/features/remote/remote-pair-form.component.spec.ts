import type { DestroyRef } from "@angular/core";
import type { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import type { PairingCheck, PairingPort, PairingState } from "@cogno/core/api/pairing-port";
import { HostError } from "@cogno/platform";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemotePairFormComponent } from "./remote-pair-form.component";

const office = { id: "abc", name: "office" };

/** Lets what was answered arrive. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
}

describe("RemotePairFormComponent", () => {
  let state$: BehaviorSubject<PairingState>;
  let pair: ReturnType<typeof vi.fn>;
  let setOpen: ReturnType<typeof vi.fn>;
  let writeText: ReturnType<typeof vi.fn>;
  let dispatch: ReturnType<typeof vi.fn>;
  let agreed: boolean;
  let destroy: () => void;
  let form: RemotePairFormComponent;
  let destroyed: (() => void)[];

  /** A form on `states`, as Angular builds it. */
  const formOn = (states: BehaviorSubject<PairingState>): RemotePairFormComponent =>
    new RemotePairFormComponent(
      { state$: states, pair, setOpen } as unknown as PairingPort,
      { writeText } as never,
      { dispatch } as unknown as NotificationCenterPort,
      { agreed: () => Promise.resolve(agreed) } as never,
      { onDestroy: (callback: () => void) => destroyed.push(callback) } as unknown as DestroyRef,
    );

  beforeEach(() => {
    state$ = new BehaviorSubject<PairingState>({
      available: true,
      openUntil: Date.now() + 300_000,
      nearby: [office],
    });
    pair = vi.fn().mockResolvedValue("office");
    setOpen = vi.fn().mockResolvedValue(undefined);
    destroyed = [];
    destroy = () => {
      for (const callback of destroyed) callback();
    };
    writeText = vi.fn().mockResolvedValue(undefined);
    dispatch = vi.fn();
    agreed = true;
    form = formOn(state$);
  });

  afterEach(() => destroy());

  it("has pairing open for as long as it is shown, and lists the machines nearby", () => {
    expect(setOpen).toHaveBeenCalledWith(true);
    expect(form.nearby()).toEqual([office]);

    destroy();

    expect(setOpen).toHaveBeenLastCalledWith(false);
  });

  it("notifies when pairing could not be opened: nothing in the form caused it", async () => {
    setOpen.mockRejectedValue(new Error("no endpoint"));
    const failing = formOn(state$);
    await settled();

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", body: "no endpoint" }),
    );
    expect(failing.error()).toBeUndefined();
  });

  it("shows the number to compare, waits for the other machine, then says whom it paired with", async () => {
    let paired!: (name: string) => void;
    const answer = vi.fn();
    pair.mockImplementation((_id: string, onCheck: (check: PairingCheck) => void) => {
      onCheck({ check: "123456", name: "office", isServer: false, answer });
      return new Promise((resolve) => (paired = resolve));
    });

    const pairing = form.pair(office);

    expect(pair).toHaveBeenCalledWith("abc", expect.any(Function));
    expect(form.state().step).toBe("comparing");
    expect(form.check()?.check).toBe("123456");
    expect(form.view()).toBe("comparing");
    expect(form.machineName()).toBe("office");

    form.answer(true);
    expect(answer).toHaveBeenCalledWith(true);
    expect(form.state().step).toBe("confirmed");

    paired("office");
    await pairing;
    expect(form.state()).toEqual({ step: "paired", name: "office" });
  });

  it("asks whether a server took the number, which it does not show", () => {
    const answer = vi.fn();
    pair.mockImplementation((_id: string, onCheck: (check: PairingCheck) => void) => {
      onCheck({ check: "123456", name: "pi", isServer: true, answer });
      return new Promise(() => undefined);
    });

    void form.pair({ id: "pi-id", name: "pi" });
    expect(form.view()).toBe("typingThere");

    form.answer(true);
    expect(answer).toHaveBeenCalledWith(true);
    expect(form.view()).toBe("confirmed");
  });

  it("goes back to choosing, with the reason, when the numbers do not match", async () => {
    pair.mockImplementation((_id: string, onCheck: (check: PairingCheck) => void) => {
      return new Promise((_resolve, reject) =>
        onCheck({
          check: "123456",
          isServer: false,
          name: "office",
          answer: () => reject(new HostError("pairingDeclined", "not confirmed")),
        }),
      );
    });

    const pairing = form.pair(office);
    form.answer(false);
    await pairing;

    expect(form.state()).toEqual({ step: "choosing" });
    expect(form.error()).toContain("not confirmed on both machines");
  });

  it("says in the app's words why the other machine was not reached", async () => {
    pair.mockRejectedValue(new HostError("pairingUnreachable", "Could not reach the machine"));

    await form.pair(office);

    expect(form.error()).toBe("Could not reach the machine");
    // Next to the list the machine was picked from.
    expect(form.nearbyError()).toBe("Could not reach the machine");
    expect(form.invitationError()).toBeUndefined();
    expect(form.state()).toEqual({ step: "choosing" });
  });

  it("asks one machine at a time", async () => {
    pair.mockReturnValue(new Promise(() => undefined));

    void form.pair(office);
    void form.pair({ id: "def", name: "laptop" });
    await settled();

    expect(pair).toHaveBeenCalledOnce();
  });

  describe("with a machine in another network", () => {
    const invitation = "ab".repeat(32);
    const paste = (value: string) => form.setPasted({ target: { value } } as unknown as Event);

    beforeEach(() => {
      state$.next({ available: true, openUntil: Date.now() + 300_000, nearby: [], invitation });
    });

    it("copies this machine's invitation", async () => {
      await form.copyInvitation();

      expect(writeText).toHaveBeenCalledWith(invitation);
    });

    it("pairs with the machine whose invitation was pasted, and calls it what it says", async () => {
      let paired!: (name: string) => void;
      pair.mockImplementation((_id: string, onCheck: (check: PairingCheck) => void) => {
        onCheck({ check: "123456", name: "office", isServer: false, answer: vi.fn() });
        return new Promise((resolve) => (paired = resolve));
      });
      paste(`  ${invitation} `);

      const pairing = form.pairByInvitation(new Event("submit"));

      expect(pair).toHaveBeenCalledWith(invitation, expect.any(Function));
      // Its name is known once it was asked.
      expect(form.machineName()).toBe("office");

      paired("office");
      await pairing;
      expect(form.state()).toEqual({ step: "paired", name: "office" });
      expect(form.pasted()).toBe("");
    });

    it("says in the app's words when what was pasted is no invitation", async () => {
      pair.mockRejectedValue(new HostError("pairingUnreachable", "This is not an invitation."));
      paste("K7Q-4MX");

      await form.pairByInvitation(new Event("submit"));

      expect(form.error()).toBe("This is not an invitation.");
      // Next to the field it was pasted into.
      expect(form.invitationError()).toBe("This is not an invitation.");
      expect(form.nearbyError()).toBeUndefined();
      expect(form.pasted()).toBe("K7Q-4MX");
    });

    it("asks nobody while nothing is pasted", async () => {
      paste("  ");

      await form.pairByInvitation(new Event("submit"));

      expect(pair).not.toHaveBeenCalled();
    });

    it("shows one way at a time, the list nearby first", () => {
      expect(form.view()).toBe("nearby");

      form.way.set("invitation");

      expect(form.view()).toBe("invitation");
    });

    it("offers no invitation where only this network is reached", () => {
      state$.next({ available: true, openUntil: Date.now() + 300_000, nearby: [] });

      expect(form.invitation()).toBeUndefined();
      // Only the one way is left.
      form.way.set("invitation");
      expect(form.view()).toBe("nearby");
    });
  });

  it("says how long pairing stays open, and offers to open it again once it closed by itself", async () => {
    state$.next({ available: true, openUntil: Date.now() + 272_400, nearby: [] });
    expect(form.left()).toBe("4:33");
    expect(form.view()).toBe("nearby");

    state$.next({ available: true, nearby: [] });
    expect(form.left()).toBeUndefined();
    expect(form.view()).toBe("ended");

    // Opened again by another window: not ended here either.
    state$.next({ available: true, openUntil: Date.now() + 300_000, nearby: [] });
    expect(form.view()).toBe("nearby");
    state$.next({ available: true, nearby: [] });

    await form.openAgain();
    expect(setOpen).toHaveBeenLastCalledWith(true);
    expect(form.view()).toBe("nearby");
  });

  it("stays closed when the user does not agree to be reachable again", async () => {
    state$.next({ available: true, nearby: [] });
    setOpen.mockClear();
    agreed = false;

    await form.openAgain();

    expect(setOpen).not.toHaveBeenCalled();
    expect(form.view()).toBe("ended");
  });

  it("does not say pairing ended before it was open", () => {
    const closed = new BehaviorSubject<PairingState>({ available: true, nearby: [] });
    const opening = formOn(closed);
    closed.next({ available: true, nearby: [] });

    expect(opening.view()).toBe("nearby");
  });

  it("says why pairing does not work on this machine", () => {
    state$.next({ available: false, reason: "Could not bind" });

    expect(form.unavailable()).toBe("Could not bind");
    expect(form.nearby()).toEqual([]);
  });
});
