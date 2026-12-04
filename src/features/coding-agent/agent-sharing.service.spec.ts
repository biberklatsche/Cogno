import { Subject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { AgentSharing } from "./agent-sharing.service";

describe("AgentSharing", () => {
  const configured = (share?: string) => ({ feature: { coding_agents: { share } } });

  function sharing(share = vi.fn().mockResolvedValue(undefined)) {
    const configuration$ = new Subject<unknown>();
    const agentSharing = new AgentSharing({ configuration$ } as never, { share } as never);
    return { configuration$, share, agentSharing };
  }

  it("shares the agents while the feature runs and its config says on, and says each change once", async () => {
    const { configuration$, share, agentSharing } = sharing();
    agentSharing.start();

    configuration$.next(configured());
    configuration$.next(configured("on"));
    configuration$.next(configured("on"));
    await vi.waitFor(() => expect(share.mock.calls).toEqual([[false], [true]]));

    agentSharing.stop();
    await vi.waitFor(() => expect(share.mock.calls).toEqual([[false], [true], [false]]));
    configuration$.next(configured("on"));
    expect(share).toHaveBeenCalledTimes(3);
  });

  it("says the next one only when the last has arrived", async () => {
    let arrived!: () => void;
    const { configuration$, share, agentSharing } = sharing(
      vi.fn(() => new Promise<void>((resolve) => (arrived = resolve))),
    );
    agentSharing.start();

    configuration$.next(configured("on"));
    configuration$.next(configured("off"));
    expect(share.mock.calls).toEqual([[true]]);

    arrived();
    await vi.waitFor(() => expect(share.mock.calls).toEqual([[true], [false]]));
  });
});
