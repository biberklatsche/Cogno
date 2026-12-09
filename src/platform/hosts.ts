import { Injectable } from "@angular/core";
import type { TerminalIpcMessage } from "@cogno/shared/domain";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { HostErrorCode, invokeHost, toHostError } from "./host-error";
import { OsType } from "./os";
import { PtyShellProfileContract, SeenSessionContract } from "./session-contracts";

/** What a connected host on another machine says about itself. */
export type HostInfo = {
  os: OsType;
};

/**
 * How far the app's connection to a paired machine is; a machine without
 * one is not connected. The same for every window.
 */
export type HostConnectionContract =
  | { status: "connecting" }
  /**
   * `hooksShared`: whether it shares its hooks; null before it said so.
   * `profiles`: what the profiles are called a shell may be started by
   * there, its default one first; none when it lets nobody.
   * `way`: whether what is said goes there directly or through the relay;
   * null before the connection said so. It changes while the connection
   * stands.
   */
  | {
      status: "connected";
      hooksShared: boolean | null;
      profiles: string[];
      way: "direct" | "relay" | null;
    }
  | { status: "failed"; failure: ConnectFailure };

/** Why a connection failed: a host's or the app's code, and words for the user. */
export type ConnectFailure = { code: HostErrorCode; message: string };

/** A profile of this machine a paired one may start a shell by. */
export type OfferedProfileContract = {
  name: string;
  profile: PtyShellProfileContract;
  /** The version of the shell integration the shell sources. */
  integrationVersion: string;
};

/** To every window: what `connections` returns changed. */
const HOST_CONNECTIONS_CHANGED_EVENT = "host-connections-changed";
/** To every window: the shells of a host are others than were read. */
const HOST_SESSIONS_CHANGED_EVENT = "host-sessions-changed";
/** To every window: an agent is gone. */
const PROGRAM_GONE_EVENT = "program-gone";

/**
 * The machines whose shells Cogno shows: this one, and the ones paired with
 * it, with a Cogno there as the other end. Every failure is a `HostError`.
 */
@Injectable({ providedIn: "root" })
export class Hosts {
  /**
   * Connects to the paired machine `id` (ARCHITECTURE.md 2.7.3), unless
   * the connection already stands.
   */
  connect(id: string): Promise<HostInfo> {
    return invokeHost<HostInfo>("host_connect", { id });
  }

  /**
   * Makes sure the shell integration scripts of `version` lie in
   * `shell-integration` of this machine's Cogno home. Scripts that are there
   * in this version are left alone.
   */
  installShellIntegration(
    version: string,
    files: ReadonlyArray<{ relativePath: string; content: string }>,
  ): Promise<void> {
    return invokeHost("host_install_shell_integration", { version, files });
  }

  /**
   * The shells that run on `host`, this machine when none is named. The
   * next time they change, `onSessionsChanged` hears of it: once, until they
   * are read again.
   */
  sessions(host: string | undefined): Promise<SeenSessionContract[]> {
    return invokeHost<SeenSessionContract[]>("host_sessions", { host: host ?? null });
  }

  /**
   * The shell `terminalId` on `host`, this machine when none is named.
   * Rejects with `sessionNotFound` when it does not run there.
   */
  session(host: string | undefined, terminalId: string): Promise<SeenSessionContract> {
    return invokeHost<SeenSessionContract>("host_session", {
      host: host ?? null,
      terminalId,
    });
  }

  /** Ends a shell on `host`, this machine when none is named, whoever shows it. */
  killSession(host: string | undefined, terminalId: string): Promise<void> {
    return invokeHost("host_kill_session", { host: host ?? null, terminalId });
  }

  /**
   * The profiles paired machines may start shells by on this one, instead of
   * those offered before; none switches that off.
   */
  offerProfiles(profiles: OfferedProfileContract[], defaultName?: string): Promise<void> {
    return invokeHost("host_offer_profiles", { profiles, default: defaultName ?? null });
  }

  /**
   * Starts a shell on the paired machine `host`, by a profile of that one -
   * its default when none is named - in `workingDir`, if that is a folder
   * there. Nobody shows it yet; returns the id it runs under. Rejects with
   * `newShellsOff` when that machine lets nobody.
   */
  startShell(host: string, start: { profile?: string; workingDir?: string }): Promise<string> {
    return invokeHost<string>("host_start_shell", {
      host,
      profile: start.profile ?? null,
      workingDir: start.workingDir ?? null,
    });
  }

  /**
   * Hangs up on the host `id`, or gives up connecting to it. Its terminals
   * end as hung up on; their shells run on there.
   */
  disconnect(id: string): Promise<void> {
    return invokeHost("host_disconnect", { id });
  }

  /** How far the connection to each paired machine is, by its id. */
  async connections(): Promise<Record<string, HostConnectionContract>> {
    const connections =
      await invokeHost<Record<string, HostConnectionContract>>("host_connections");
    for (const connection of Object.values(connections)) {
      if (connection.status === "failed") {
        // A code of a later app is unknown here, as with every failure.
        const { code, message } = toHostError(connection.failure);
        connection.failure = { code, message };
      }
    }
    return connections;
  }

  /** Whether paired machines follow the hooks of the processes on this one. */
  shareHooks(on: boolean): Promise<void> {
    return invokeHost("host_share_hooks", { on });
  }

  /**
   * What was kept of agents' hooks, as Cogno messages, as far as it is for
   * this window, which has just begun.
   */
  keptHooks(): Promise<TerminalIpcMessage[]> {
    return invokeHost("host_kept_hooks");
  }

  /**
   * The program whose hooks were kept for a terminal on `host`, this machine
   * when none is named, is gone: the shell is back at its prompt.
   */
  onProgramGone(
    listener: (terminalId: string, host: string | undefined) => void,
  ): Promise<UnlistenFn> {
    return listen<{ terminalId: string; host: string | null }>(PROGRAM_GONE_EVENT, ({ payload }) =>
      listener(payload.terminalId, payload.host ?? undefined),
    );
  }

  /** The shells on `host`, this machine when none is named, are others than were read. */
  onSessionsChanged(listener: (host: string | undefined) => void): Promise<UnlistenFn> {
    return listen<string | null>(HOST_SESSIONS_CHANGED_EVENT, ({ payload }) =>
      listener(payload ?? undefined),
    );
  }

  /** What `connections` returns changed, whichever window caused it. */
  onConnectionsChanged(listener: () => void): Promise<UnlistenFn> {
    return listen(HOST_CONNECTIONS_CHANGED_EVENT, () => listener());
  }
}
