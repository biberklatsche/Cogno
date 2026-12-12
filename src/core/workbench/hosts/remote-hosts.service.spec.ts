import { HostConnectionContract, Hosts } from "@cogno/platform/hosts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteHostsService } from "./remote-hosts.service";

describe("RemoteHostsService", () => {
  /** What the app says of its connections. */
  let app: Record<string, HostConnectionContract>;
  let connect: ReturnType<typeof vi.fn>;
  let hangUp: ReturnType<typeof vi.fn>;
  let changed: () => void;
  let service: RemoteHostsService;
  let seen: ReadonlyMap<string, HostConnectionContract>;

  const settled = () => new Promise((resolve) => setTimeout(resolve));

  function create(): RemoteHostsService {
    const hosts = {
      connect,
      disconnect: hangUp,
      connections: vi.fn(() => Promise.resolve({ ...app })),
      onConnectionsChanged: vi.fn((listener) => {
        changed = listener;
        return Promise.resolve(() => undefined);
      }),
    } as unknown as Hosts;
    return new RemoteHostsService(hosts, { onDestroy: vi.fn() } as never);
  }

  beforeEach(() => {
    app = {};
    connect = vi.fn().mockResolvedValue({ os: "linux" });
    hangUp = vi.fn().mockResolvedValue(undefined);
  });

  it("knows at its start what the app is connected to, from whichever window", async () => {
    app = { mac: { status: "connected", statusShared: null, profiles: [], way: null } };
    service = create();
    service.connections$.subscribe((connections) => (seen = connections));
    await settled();

    expect(seen.get("mac")).toEqual({
      status: "connected",
      statusShared: null,
      profiles: [],
      way: null,
    });
  });

  it("follows what the app says: connecting, connected, not connected", async () => {
    service = create();
    service.connections$.subscribe((connections) => (seen = connections));
    await settled();
    expect(seen.get("mac")).toBeUndefined();

    const said: Record<string, HostConnectionContract>[] = [
      { mac: { status: "connecting" } },
      { mac: { status: "connected", statusShared: null, profiles: [], way: null } },
      {},
    ];
    for (const next of said) {
      app = next;
      changed();
      await settled();
      expect(seen.get("mac")).toEqual(next["mac"]);
    }
  });
});
