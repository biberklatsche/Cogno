import type { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import type { PairingPort, PairingRequest } from "@cogno/core/api/pairing-port";
import { DialogRef, type DialogService } from "@cogno/shared/ui";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RemotePairingCheckDialogComponent } from "./remote-pairing-check-dialog.component";
import { RemotePairingRequestPrompt } from "./remote-pairing-request.prompt";

describe("RemotePairingRequestPrompt", () => {
  let requests$: Subject<PairingRequest>;
  let requestEnded$: Subject<number>;
  let dispatch: ReturnType<typeof vi.fn>;
  let answer: (id: number, confirmed: boolean) => void;
  let open: ReturnType<typeof vi.fn>;
  let dialog: DialogRef<boolean>;
  let prompt: RemotePairingRequestPrompt;

  const asked = ({ id, name }: { id: number; name: string }) =>
    requests$.next({ id, name, answer: (confirmed) => answer(id, confirmed) });
  const request = ({ id, name, check }: { id: number; name: string; check: string }) =>
    requests$.next({ id, name, check, answer: (confirmed) => answer(id, confirmed) });
  const ended = (id: number) => requestEnded$.next(id);

  beforeEach(() => {
    requests$ = new Subject();
    requestEnded$ = new Subject();
    answer = vi.fn<(id: number, confirmed: boolean) => void>();
    open = vi.fn(() => {
      dialog = new DialogRef<boolean>(1, () => undefined);
      return dialog;
    });
    dispatch = vi.fn();
    prompt = new RemotePairingRequestPrompt(
      { requests$, requestEnded$ } as unknown as PairingPort,
      { open } as unknown as DialogService,
      { dispatch } as unknown as NotificationCenterPort,
    );
    prompt.listen();
  });

  it("listens once while it does, and not at all once it was stopped", () => {
    prompt.listen();
    request({ id: 1, name: "laptop", check: "123456" });
    expect(open).toHaveBeenCalledOnce();

    prompt.stop();
    request({ id: 2, name: "laptop", check: "123456" });
    expect(open).toHaveBeenCalledOnce();

    prompt.listen();
    request({ id: 3, name: "laptop", check: "123456" });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("declines what is still asked when it is stopped", async () => {
    asked({ id: 1, name: "laptop" });

    prompt.stop();

    await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(1, false));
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
    expect(open.mock.calls[0][0]).toBe(RemotePairingCheckDialogComponent);
    expect(open.mock.calls[0][1].data).toEqual({ name: "laptop", check: "123456" });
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
