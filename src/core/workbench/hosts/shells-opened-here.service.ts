import { Injectable } from "@angular/core";
import { SeenSessionContract } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { Observable } from "rxjs";
import { SessionsReading } from "./sessions-reading";

/**
 * The shells paired machines opened on this one. Read while somebody looks:
 * no pane here shows them.
 */
@Injectable({ providedIn: "root" })
export class ShellsOpenedHere {
  readonly sessions$ = new Observable<readonly SeenSessionContract[]>((subscriber) => {
    const reading = new SessionsReading(
      () => this.hosts.sessions(undefined),
      (read) => {
        if (read.status !== "loaded") return;
        subscriber.next(read.sessions.filter(({ openedBy }) => openedBy !== null));
      },
    );
    const listening = this.hosts.onSessionsChanged((host) => {
      if (host === undefined) reading.changed();
    });
    void listening.then(() => reading.changed());
    return () => {
      reading.stop();
      void listening.then((unlisten) => unlisten());
    };
  });

  constructor(private readonly hosts: Hosts) {}
}
