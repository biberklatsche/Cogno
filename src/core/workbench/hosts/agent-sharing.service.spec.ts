import type { DestroyRef } from "@angular/core";
import { Subject } from "rxjs";
import { expect, it, vi } from "vitest";
import { AgentSharing } from "./agent-sharing.service";

it("says the next one only when the last has arrived", async () => {
  const config$ = new Subject<unknown>();
  let arrived!: () => void;
  const shareAgents = vi.fn(() => new Promise<void>((resolve) => (arrived = resolve)));
  new AgentSharing(
    { config$ } as never,
    { shareAgents } as never,
    { onDestroy: () => () => undefined } as unknown as DestroyRef,
  );
  config$.next({ remote: { share_agents: "on" } });
  config$.next({ remote: { share_agents: "off" } });
  expect(shareAgents.mock.calls).toEqual([[true]]);

  arrived();
  await vi.waitFor(() => expect(shareAgents.mock.calls).toEqual([[true], [false]]));
});

it("shares the agents only while the config says on, and says so once", async () => {
  const config$ = new Subject<unknown>();
  const shareAgents = vi.fn().mockResolvedValue(undefined);
  new AgentSharing(
    { config$ } as never,
    { shareAgents } as never,
    { onDestroy: () => () => undefined } as unknown as DestroyRef,
  );

  config$.next({});
  config$.next({ remote: { share_agents: "on" } });
  config$.next({ remote: { share_agents: "on" } });
  config$.next({ remote: { share_agents: "off" } });

  await vi.waitFor(() => expect(shareAgents.mock.calls).toEqual([[false], [true], [false]]));
});
