import type { DestroyRef } from "@angular/core";
import { Subject } from "rxjs";
import { expect, it, vi } from "vitest";
import { AgentSharing } from "./agent-sharing.service";

it("shares the agents only while the config says on, and says so once", () => {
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

  expect(shareAgents.mock.calls).toEqual([[false], [true], [false]]);
});
