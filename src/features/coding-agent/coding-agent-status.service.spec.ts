import type { TerminalProgramStatus } from "@cogno/core/api/program-status-port";
import type { ProgramRecord } from "@cogno/shared/domain";
import { BehaviorSubject, Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_ICONS } from "./agent-icons";
import { CodingAgentStatusService } from "./coding-agent-status.service";

describe("CodingAgentStatusService", () => {
  let statuses$: BehaviorSubject<ReadonlyMap<string, TerminalProgramStatus>>;
  let placements$: Subject<void>;
  let placements: Map<string, { tabTitle: string; machine?: string }>;
  let animation: { register: ReturnType<typeof vi.fn>; unregister: ReturnType<typeof vi.fn> };
  let dispatch: ReturnType<typeof vi.fn>;
  let titles: Map<string, string>;
  let titleChanges$: Subject<{ terminalId: string; title: string | undefined }>;
  let service: CodingAgentStatusService;

  const status = (
    terminalId: string,
    records: ProgramRecord[],
    more: Partial<TerminalProgramStatus> = {},
  ): TerminalProgramStatus => ({ terminalId, records, running: true, quiet: false, ...more });
  const reported = (...all: TerminalProgramStatus[]) =>
    statuses$.next(new Map(all.map((one) => [one.terminalId, one])));
  const codex = (state: ProgramRecord["state"], more: Partial<ProgramRecord> = {}) => ({
    id: "",
    state,
    app: "codex",
    ...more,
  });

  beforeEach(() => {
    statuses$ = new BehaviorSubject<ReadonlyMap<string, TerminalProgramStatus>>(new Map());
    placements$ = new Subject();
    placements = new Map([["t1", { tabTitle: "api" }]]);
    animation = { register: vi.fn(), unregister: vi.fn() };
    dispatch = vi.fn();
    titles = new Map();
    titleChanges$ = new Subject();
    service = new CodingAgentStatusService(
      { statuses$ } as never,
      animation as never,
      {
        cwdChanges$: new Subject(),
        getCwd: (id: string) => `/work/${id}`,
        titleChanges$,
        getTitle: (id: string) => titles.get(id),
      } as never,
      { changes$: placements$, getPlacement: (id: string) => placements.get(id) } as never,
      { dispatch } as never,
    );
    service.start();
  });

  it("shows an agent with what it reports, the tab it runs in and what else is reported there", () => {
    reported(
      status("t1", [
        codex("working", { title: "Fix the tests", msg: "cargo test", progress: 40 }),
        { id: "explore", state: "done", app: "codex", title: "Explore" },
      ]),
    );

    expect(service.activeAgents()).toEqual([
      expect.objectContaining({
        terminalId: "t1",
        name: "Codex",
        icon: AGENT_ICONS.codex,
        report: expect.objectContaining({ state: "working", title: "Fix the tests", progress: 40 }),
        others: [expect.objectContaining({ id: "explore", state: "done" })],
        placement: { tabTitle: "api" },
        cwd: "/work/t1",
      }),
    ]);
    expect(animation.register).toHaveBeenCalledWith("t1", "coding-agent-status", {
      indicator: { motif: "face", mood: "busy" },
      priority: 50,
    });
  });

  it("works on what the agent reports, else on the title it gave its terminal, and follows it", () => {
    titles.set("t1", "✳ Fix the tests");
    reported(status("t1", [codex("working")]));
    expect(service.activeAgents()[0].task).toBe("✳ Fix the tests");

    titleChanges$.next({ terminalId: "t1", title: "Write the docs" });
    expect(service.activeAgents()[0].task).toBe("Write the docs");

    titleChanges$.next({ terminalId: "t1", title: undefined });
    expect(service.activeAgents()[0].task).toBeUndefined();

    reported(status("t1", [codex("working", { title: "Its own words" })]));
    titleChanges$.next({ terminalId: "t1", title: "Write the docs" });
    expect(service.activeAgents()[0].task).toBe("Its own words");
  });

  it("lists what else is reported with what needs the user most first", () => {
    reported(
      status("t1", [
        codex("working"),
        { id: "a", state: "done" },
        { id: "b", state: "working" },
        { id: "c", state: "blocked" },
        { id: "d", state: "idle" },
        { id: "e", state: "error" },
        { id: "f", state: "working" },
      ]),
    );

    const others = service.activeAgents()[0].others.map((other) => other.id);

    // An error before a question, then who works; the rest as reported.
    expect(others).toEqual(["e", "c", "b", "f", "a", "d"]);
  });

  it("shows no program it does not know as an agent, and none that is gone", () => {
    reported(
      status("t1", [{ id: "", state: "working", app: "cargo" }]),
      status("t2", [{ id: "", state: "working" }]),
      status("t3", [codex("done")], { running: false }),
      // Only a task beneath it reports: that is not the agent's own state.
      status("t4", [{ id: "task", state: "error", app: "codex" }]),
    );

    expect(service.activeAgents()).toEqual([]);
    expect(animation.register).not.toHaveBeenCalled();
  });

  it("notifies when an agent is done, needs the user or failed - once per change", () => {
    reported(status("t1", [codex("working")]));
    expect(dispatch).not.toHaveBeenCalled();

    reported(status("t1", [codex("blocked", { blockedOn: "permission" })]));
    reported(status("t1", [codex("blocked", { blockedOn: "permission", msg: "again" })]));
    reported(status("t1", [codex("done")]));
    reported(status("t1", [codex("error")]));

    expect(dispatch.mock.calls.map(([sent]) => [sent.event.id, sent.body])).toEqual([
      ["question", "Codex in api"],
      ["ready", "Codex in api"],
      ["error", "Codex in api"],
    ]);
  });

  it("does not notify of what only says how things stand", () => {
    reported(status("t1", [codex("blocked")], { quiet: true }));

    expect(service.attention()).toBe("blocked");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("names the machine of an agent that runs on another one", () => {
    placements.set("r1", { tabTitle: "deploy", machine: "Office" });

    reported(status("r1", [codex("done")]));

    expect(dispatch.mock.calls[0][0].body).toBe("Codex on Office in deploy");
  });

  it("keeps since when an agent is in its state, and follows its tab", () => {
    vi.useFakeTimers({ now: 1000 });
    reported(status("t1", [codex("working")]));
    vi.setSystemTime(5000);
    reported(status("t1", [codex("working", { msg: "next" })]));
    expect(service.activeAgents()[0].since).toBe(1000);

    reported(status("t1", [codex("done")]));
    expect(service.activeAgents()[0].since).toBe(5000);

    placements.set("t1", { tabTitle: "renamed" });
    placements$.next();
    expect(service.activeAgents()[0].placement?.tabTitle).toBe("renamed");
    vi.useRealTimers();
  });

  it("takes an agent off its terminal when it is gone, and all of them when the feature stops", () => {
    reported(status("t1", [codex("working")]), status("t2", [codex("error")]));
    expect(service.attention()).toBe("error");

    reported(status("t2", [codex("error")]));
    expect(animation.unregister).toHaveBeenCalledWith("t1", "coding-agent-status");

    service.stop();
    expect(animation.unregister).toHaveBeenCalledWith("t2", "coding-agent-status");
    expect(service.activeAgents()).toEqual([]);

    reported(status("t1", [codex("working")]));
    expect(service.activeAgents()).toEqual([]);
  });
});
