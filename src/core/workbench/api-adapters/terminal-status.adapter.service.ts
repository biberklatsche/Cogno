import { Injectable } from "@angular/core";
import { TerminalStatusPort } from "@cogno/core/api/terminal-status-port";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { map } from "rxjs";

@Injectable({ providedIn: "root" })
export class TerminalStatusAdapterService extends TerminalStatusPort {
  readonly indicators$ = this.busyIndicators.all$.pipe(
    map((registrations) => {
      const byPriority = [...registrations].sort((a, b) => a.priority - b.priority);
      return new Map(byPriority.map(({ terminalId, indicator }) => [terminalId, indicator]));
    }),
  );

  constructor(private readonly busyIndicators: BusyIndicatorService) {
    super();
  }
}
