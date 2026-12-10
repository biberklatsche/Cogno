import type { ProgramRecord } from "@cogno/shared/domain";
import { describe, expect, it } from "vitest";
import type { ProgramStatusMessage } from "./program-status";
import contract from "./program-status.contract.json";

describe("a program status as the app sends it", () => {
  // The app's side writes the same file (`program_status.rs`): a field that
  // is renamed there no longer fits here.
  it("has the fields the window reads, and only fields it knows", () => {
    const fields = [
      "terminalId",
      "host",
      "records",
      "running",
      "quiet",
    ] as const satisfies ReadonlyArray<keyof ProgramStatusMessage>;
    const ofARecord = [
      "id",
      "state",
      "blockedOn",
      "progress",
      "app",
      "title",
      "msg",
    ] as const satisfies ReadonlyArray<keyof ProgramRecord>;

    expect(Object.keys(contract)).toEqual(fields);
    expect(Object.keys(contract.records[0])).toEqual(ofARecord);
  });

  it("leaves out what a record does not say", () => {
    expect(Object.keys(contract.records[1])).toEqual(["id", "state", "app"]);
  });
});
