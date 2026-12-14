import { describe, expect, it, vi } from "vitest";
import { CommandRecorder } from "../recorder/command-recorder";
import type { SessionFact } from "../session-facts";
import { TerminalCommandHistoryStore } from "./command-history.store";
import { SessionModel } from "./session-model";

function recorderStub(): CommandRecorder {
  return {
    initialize: vi.fn(),
    onCwdChanged: vi.fn(),
    onCommandExecuted: vi.fn(),
  } as unknown as CommandRecorder;
}

describe("SessionModel", () => {
  it("sets and clears the unread notification", () => {
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorderStub());
    model.initialize("terminal-1", "Bash", undefined, "linux");

    expect(model.hasUnreadNotification).toBe(false);
    model.markUnreadNotification();
    expect(model.hasUnreadNotification).toBe(true);
    model.clearUnreadNotification();
    expect(model.hasUnreadNotification).toBe(false);
  });

  it("reports the working directory as a backend path and the change to the recorder", () => {
    const recorder = recorderStub();
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorder);
    model.initialize("terminal-1", "Bash", undefined, "linux");
    const reported: SessionFact[] = [];
    model.facts$.subscribe((fact) => reported.push(fact));

    model.updateCwd("/home/me");
    model.updateCwd("/home/me");

    expect(reported).toEqual([
      { type: "cwdReported", cwd: "/home/me" },
      { type: "cwdReported", cwd: "/home/me" },
    ]);
    expect(recorder.onCwdChanged).toHaveBeenCalledTimes(1);
    expect(model.state.cwd).toBe("/home/me");
  });

  it("says when a command starts and ends, and once more on dispose", () => {
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorderStub());
    model.initialize("terminal-1", "Bash", undefined, "linux");
    const busy: boolean[] = [];
    model.facts$.subscribe((fact) => {
      if (fact.type === "busyChanged") busy.push(fact.isBusy);
    });

    model.updateInput({ text: "ls -la", cursorIndex: 6, maxCursorIndex: 6 });
    model.startCommand();
    expect(model.isCommandRunning).toBe(true);
    expect(model.input.text).toBe("");
    model.endCommand();
    model.dispose();

    expect(busy).toEqual([true, false, false]);
  });

  it("degrades to an unknown context for nested, privileged and remote shells", () => {
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorderStub());
    model.initialize("terminal-1", "Bash", undefined, "linux");

    for (const command of [
      "sudo -i",
      "bash",
      "ssh host",
      "/usr/bin/su -",
      "docker exec -it c sh",
    ]) {
      model.updateInput({ text: command, cursorIndex: 0, maxCursorIndex: 0 });
      model.startCommand();
      expect(model.state.isContextKnown, command).toBe(false);
      model.popContextOnCommandEnd();
      model.endCommand();
      expect(model.state.isContextKnown, command).toBe(true);
    }

    model.updateInput({ text: "ls -la", cursorIndex: 0, maxCursorIndex: 0 });
    model.startCommand();
    expect(model.state.isContextKnown).toBe(true);
  });

  it("has no command duration once the command ended", () => {
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorderStub());
    model.initialize("terminal-1", "Bash", undefined, "linux");

    model.startCommand("ls");
    expect(model.getCommandDuration()).toBeDefined();
    model.endCommand();

    expect(model.getCommandDuration()).toBeUndefined();
  });

  it("clears the program's title when the command ends", () => {
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorderStub());
    model.initialize("terminal-1", "Bash", undefined, "linux");
    const facts: SessionFact[] = [];
    model.startCommand("vim");
    model.setTitle("vim");
    model.facts$.subscribe((fact) => facts.push(fact));

    model.endCommand();

    expect(facts).toContainEqual({ type: "titleChanged", title: undefined });
    expect(model.state.title).toBeUndefined();
  });

  it("hands an executed command to the recorder and states it as a fact", () => {
    const recorder = recorderStub();
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorder);
    model.initialize("terminal-1", "Bash", undefined, "linux");
    const facts: SessionFact[] = [];
    model.facts$.subscribe((fact) => facts.push(fact));

    model.updateCommand({ id: "1", directory: "/tmp", user: "me", machine: "box" });
    model.updateInput({ text: "git status", cursorIndex: 10, maxCursorIndex: 10 });
    model.startCommand();
    const executed = model.updateCommand({
      id: "2",
      directory: "/tmp",
      user: "me",
      machine: "box",
      command: "git status",
      returnCode: "0",
      duration: "12",
    });

    expect(executed?.command).toBe("git status");
    expect(recorder.onCommandExecuted).toHaveBeenLastCalledWith(executed);
    expect(facts).toContainEqual({ type: "commandCompleted", command: executed });
    expect(model.commands).toHaveLength(2);
  });
  describe("expected cursor", () => {
    function modelAt(cursorIndex: number): SessionModel {
      const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorderStub());
      model.updateInput({ text: "hello world", cursorIndex, maxCursorIndex: 11 });
      return model;
    }

    it("edits from the reported cursor until the editor expects another", () => {
      const model = modelAt(3);
      expect(model.editingCursorIndex).toBe(3);

      model.expectCursorAt(6);

      expect(model.editingCursorIndex).toBe(6);
      expect(model.input.cursorIndex).toBe(3);
    });

    it("keeps the expectation while the shell reports the cursor on its way", () => {
      const model = modelAt(3);
      model.expectCursorAt(6);

      model.updateInput({ ...model.input, cursorIndex: 4 });
      model.updateInput({ ...model.input, cursorIndex: 6 });
      model.updateInput({ ...model.input, cursorIndex: 7 });

      expect(model.editingCursorIndex).toBe(6);
    });

    it("moves the expectation along when the echo of earlier typing arrives", () => {
      const model = modelAt(11);
      model.expectCursorAt(8);

      model.updateInput({ ...model.input, text: "hello worldx", cursorIndex: 12 });

      expect(model.editingCursorIndex).toBe(9);
    });

    it("drops the expectation when the text changes otherwise", () => {
      const model = modelAt(3);
      model.expectCursorAt(6);

      model.updateInput({ ...model.input, text: "hello world --all", cursorIndex: 17 });

      expect(model.editingCursorIndex).toBe(17);
    });

    it("drops the expectation when a command starts", () => {
      const model = modelAt(3);
      model.expectCursorAt(6);

      model.startCommand();

      expect(model.editingCursorIndex).toBe(0);
    });
  });
});
