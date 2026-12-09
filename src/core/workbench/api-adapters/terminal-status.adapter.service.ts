import { Injectable } from "@angular/core";
import { TerminalStatus, TerminalStatusPort } from "@cogno/core/api/terminal-status-port";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { map } from "rxjs";

@Injectable({ providedIn: "root" })
export class TerminalStatusAdapterService extends TerminalStatusPort {
  readonly statuses$ = this.busyIndicators.all$.pipe(
    map((registrations) => {
      // Of several on one terminal, the one with the highest priority.
      const byPriority = [...registrations].sort((a, b) => a.priority - b.priority);
      return new Map(
        byPriority.map(({ terminalId, indicator, priority }): [string, TerminalStatus] => [
          terminalId,
          { indicator, priority },
        ]),
      );
    }),
  );

  constructor(private readonly busyIndicators: BusyIndicatorService) {
    super();
  }
}
