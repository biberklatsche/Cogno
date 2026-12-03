import type { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import type { Pairing, PairingAskedContract, PairingRequestContract } from "@cogno/platform";
import { DialogRef, type DialogService } from "@cogno/shared/ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RemotePairingRequestPrompt } from "./remote-pairing-request.prompt";

describe("RemotePairingRequestPrompt", () => {
  let asked: (asked: PairingAskedContract) => void;
  let dispatch: ReturnType<typeof vi.fn>;
  let request: (request: PairingRequestContract) => void;
  let ended: (id: number) => void;
  let answer: ReturnType<typeof vi.fn>;
  let open: ReturnType<typeof vi.fn>;
  let dialog: DialogRef<boolean>;
  let unlisten: ReturnType<typeof vi.fn>;
  let onRequest: ReturnType<typeof vi.fn>;
  let prompt: RemotePairingRequestPrompt;

  beforeEach(() => {
    answer = vi.fn().mockResolvedValue(undefined);
    open = vi.fn(() => {
      dialog = new DialogRef<boolean>(1, () => undefined);
      return dialog;
    });
    unlisten = vi.fn();
    dispatch = vi.fn();
    onRequest = vi.fn((listener) => {
      request = listener;
      return Promise.resolve(unlisten);
    });
    prompt = new RemotePairingRequestPrompt(
      {
        answer,
        onAsked: vi.fn((listener) => {
          asked = listener;
          return Promise.resolve(unlisten);
        }),
        onRequest,
        onRequestEnded: vi.fn((listener) => {
          ended = listener;
          return Promise.resolve(unlisten);
        }),
      } as unknown as Pairing,
      { open } as unknown as DialogService,
      { dispatch } as unknown as NotificationCenterPort,
    );
    prompt.listen();
  });

  it("listens once while it does, and not at all once it was stopped", async () => {
    prompt.listen();
    expect(onRequest).toHaveBeenCalledOnce();

    prompt.stop();
    await Promise.resolve();
    await Promise.resolve();
    // Every listener is gone.
    expect(unlisten).toHaveBeenCalledTimes(3);

    prompt.listen();
    expect(onRequest).toHaveBeenCalledTimes(2);
  });

  it("asks whether the pairing goes on before there is a number", async () => {
    asked({ id: 1, name: "laptop" });

    expect(open.mock.calls[0][1].data.message).toContain("laptop wants to pair");
    dialog.close(true);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(1, true));

    request({ id: 1, name: "laptop", check: "123456" });
    expect(open).toHaveBeenCalledTimes(2);
    ended(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("says so when a pairing the user let go on ends without a number", async () => {
    asked({ id: 1, name: "laptop" });
    dialog.close(true);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(1, true));

    ended(1);

    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("says nothing when the user declined, or was not answered yet", async () => {
    asked({ id: 1, name: "laptop" });
    dialog.close(false);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(1, false));
    ended(1);

    asked({ id: 2, name: "laptop" });
    ended(2);

    expect(dispatch).not.toHaveBeenCalled();
  });

  it("asks the user, naming the machine and the number it shows", () => {
    request({ id: 1, name: "laptop", check: "123456" });

    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.calls[0][1].data).toMatchObject({
      message: "Does laptop show 123456?",
      confirmLabel: "They match",
      cancelLabel: "Decline",
    });
  });

  it("confirms when the user says the numbers match", async () => {
    request({ id: 1, name: "laptop", check: "123456" });

    dialog.close(true);

    await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(1, true));
  });

  it("declines when the dialog is closed any other way", async () => {
    request({ id: 1, name: "laptop", check: "123456" });

    dialog.close();

    await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(1, false));
  });

  it("closes the dialog unanswered when the request ends first", async () => {
    request({ id: 1, name: "laptop", check: "123456" });

    ended(1);
    await Promise.resolve();

    expect(dialog.closed()).toBe(false);
    expect(answer).not.toHaveBeenCalled();
  });

  it("leaves the dialog of another request open", () => {
    request({ id: 1, name: "laptop", check: "123456" });

    ended(2);

    expect(dialog.closed()).toBeUndefined();
  });
});
