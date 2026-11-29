import { beforeEach, describe, expect, it, vi } from "vitest";
import { RunQuestions } from "./run-questions";

type Handler = (event: { payload: unknown }) => void;

const windowListenMock = vi.hoisted(() =>
  vi.fn<(event: string, handler: Handler) => Promise<() => void>>(),
);
const globalListenMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: globalListenMock }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: windowListenMock }),
}));

describe("RunQuestions", () => {
  beforeEach(() => {
    windowListenMock.mockReset();
    windowListenMock.mockResolvedValue(() => undefined);
    globalListenMock.mockReset();
  });

  it("hears the questions of its own window only, not those sent to another", async () => {
    const heard: unknown[] = [];

    await new RunQuestions().onQuestion((question) => heard.push(question));

    expect(globalListenMock).not.toHaveBeenCalled();
    expect(windowListenMock).toHaveBeenCalledWith("run-question", expect.any(Function));
    const question = { requestId: "r1", sessionId: "s1", kind: "prompt", payload: { text: "?" } };
    windowListenMock.mock.calls[0]?.[1]({ payload: question });
    expect(heard).toEqual([question]);
  });

  it("hears on its own window that a question was closed", async () => {
    const closed: string[] = [];

    await new RunQuestions().onClosed((requestId) => closed.push(requestId));

    expect(globalListenMock).not.toHaveBeenCalled();
    windowListenMock.mock.calls[0]?.[1]({ payload: { requestId: "r1" } });
    expect(closed).toEqual(["r1"]);
  });
});
