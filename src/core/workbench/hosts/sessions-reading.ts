import { SeenSessionContract, toHostError } from "@cogno/platform";

/** What is known of the shells on a host. */
export type KnownSessions =
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly sessions: readonly SeenSessionContract[] }
  | { readonly status: "failed"; readonly reason: string };

/** The least time between two readings: a title can change many times a second. */
const READ_GAP_MS = 500;
/** When a host that could not say is asked again. */
const RETRY_MS = 5000;

/**
 * Reads the shells on one host, whenever they changed, until it is stopped.
 * A host says that they changed once after each reading, so none is missed.
 */
export class SessionsReading {
  private timer?: ReturnType<typeof setTimeout>;
  private asking = false;
  /** They changed while the host was asked. */
  private again = false;
  private lastRead = 0;
  private stopped = false;

  constructor(
    private readonly ask: () => Promise<readonly SeenSessionContract[]>,
    private readonly onRead: (read: KnownSessions) => void,
  ) {}

  changed(): void {
    if (this.stopped) return;
    if (this.asking) {
      this.again = true;
      return;
    }
    this.readIn(Math.max(0, this.lastRead + READ_GAP_MS - Date.now()));
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private readIn(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.read(), delay);
  }

  private async read(): Promise<void> {
    this.asking = true;
    this.again = false;
    this.lastRead = Date.now();
    let read: KnownSessions;
    try {
      read = { status: "loaded", sessions: await this.ask() };
    } catch (error) {
      read = { status: "failed", reason: toHostError(error).message };
    }
    this.asking = false;
    if (this.stopped) return;
    this.onRead(read);
    if (this.again) this.changed();
    else if (read.status === "failed") this.readIn(RETRY_MS);
  }
}
