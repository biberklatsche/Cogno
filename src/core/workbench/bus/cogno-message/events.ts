import { MessageBase } from "@cogno/core/workbench/bus/message-base";
import { TerminalIpcMessage } from "@cogno/shared/domain";

export type TerminalIpcMessageEvent = MessageBase<"TerminalIpcMessage", TerminalIpcMessage>;
