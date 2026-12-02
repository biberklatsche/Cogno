import { beforeEach, describe, expect, it, vi } from "vitest";
import { CliActionListener } from "./cli-action";
import { CognoMessageListener } from "./cogno-message";
import { listenInThisWindow } from "./window-events";

type Handler = (event: { payload: unknown }) => void;

const windowListenMock = vi.hoisted(() =>
  vi.fn<(event: string, handler: Handler) => Promise<() => void>>(),
);
const globalListenMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/event", () => ({ listen: globalListenMock }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: windowListenMock }),
}));

describe("events sent to one window", () => {
  const unlisten = () => undefined;

  beforeEach(() => {
    windowListenMock.mockReset();
    windowListenMock.mockResolvedValue(unlisten);
    globalListenMock.mockReset();
  });

  /** What the listener registered for `event` hears when the window gets `payload`. */
  const send = (event: string, payload: unknown) =>
    windowListenMock.mock.calls.find(([name]) => name === event)?.[1]({ payload });

  it("are heard on this window, with their payload, and can be unlistened", async () => {
    const heard: string[] = [];

    const stop = await listenInThisWindow<string>("some-event", (payload) => heard.push(payload));
    send("some-event", "for this window");

    expect(heard).toEqual(["for this window"]);
    expect(stop).toBe(unlisten);
    expect(globalListenMock).not.toHaveBeenCalled();
  });

  it("is how a cli action and its notice reach the one window they are for", async () => {
    const actions: string[] = [];
    const notices: string[] = [];
    const listener = new CliActionListener();

    await listener.register((command) => actions.push(command));
    await listener.registerNotice((notice) => notices.push(notice));
    send("cli-action", "new_tab");
    send("cli-notice", "ignored");

    expect(actions).toEqual(["new_tab"]);
    expect(notices).toEqual(["ignored"]);
    expect(globalListenMock).not.toHaveBeenCalled();
  });

  it("is how a terminal's message reaches the window that holds the terminal", async () => {
    const messages: unknown[] = [];

    await new CognoMessageListener().register((message) => messages.push(message));
    send("cogno-message", { terminalId: "t1" });

    expect(messages).toEqual([{ terminalId: "t1" }]);
    expect(globalListenMock).not.toHaveBeenCalled();
  });
});
