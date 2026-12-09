import { Injectable } from "@angular/core";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { TerminalIpcMessage } from "@cogno/shared/domain";

@Injectable({
  providedIn: "root",
})
export class CognoMessageDispatcher {
  constructor(private bus: AppBus) {}

  dispatch(message: TerminalIpcMessage): void {
    this.bus.publish({
      type: "TerminalIpcMessage",
      payload: {
        command: message.command,
        args: message.args,
        terminalId: message.terminalId,
        payload: message.payload,
        host: message.host,
        notify: message.notify,
      },
    });
  }
}
