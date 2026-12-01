import { describe, expect, it } from "vitest";
import type { RunEvent } from "@homebase/protocol";
import { deriveSubagents, elapsed, subagentCounts } from "../src/subagents";

let idx = 0;
const ev = (kind: RunEvent["kind"], data: Record<string, unknown>, at = 1000 + idx * 1000): RunEvent =>
  ({ runId: "run_1", idx: idx++, at, kind, data }) as RunEvent;

function sample(): RunEvent[] {
  idx = 0;
  return [
    ev("text", { text: "I'll split this up." }),
    ev("tool_call", { toolUseId: "toolu_a", tool: "Agent", title: "Sub-agent: Find usages", input: { description: "Find usages", prompt: "Find every caller of send()", subagent_type: "Explore" } }),
    ev("tool_call", { toolUseId: "toolu_b", tool: "Agent", title: "Sub-agent: Check tests", input: { description: "Check tests", prompt: "Run the tests" } }),
    ev("tool_call", { toolUseId: "toolu_a1", tool: "Grep", title: "Search for send(", input: {}, parentToolUseId: "toolu_a" }),
    ev("tool_result", { toolUseId: "toolu_a1", output: "3 files", parentToolUseId: "toolu_a" }),
    ev("text", { text: "Found three callers.", parentToolUseId: "toolu_a" }),
    ev("tool_call", { toolUseId: "toolu_b1", tool: "Bash", title: "Run tests", input: {}, parentToolUseId: "toolu_b" }),
    ev("tool_result", { toolUseId: "toolu_a", tool: "Agent", output: "send() is called from three files.", isError: false }),
    ev("tool_call", { toolUseId: "toolu_c", tool: "Read", title: "Read a.ts", input: {} }),
  ];
}

describe("sub-agents from run events", () => {
  it("finds each sub-agent, its steps, what it is doing now and its report", () => {
    const [a, b] = deriveSubagents(sample(), true);
    expect(a).toMatchObject({ id: "toolu_a", title: "Find usages", type: "Explore", prompt: "Find every caller of send()", status: "done", steps: 1, current: "Search for send(", report: "send() is called from three files." });
    expect(a.events.map((e) => e.kind)).toEqual(["tool_call", "tool_result", "text"]);
    expect(b).toMatchObject({ id: "toolu_b", title: "Check tests", type: null, status: "running", steps: 1, current: "Run tests", report: null, endedAt: null });
    expect(subagentCounts([a, b])).toEqual({ total: 2, running: 1, done: 1, failed: 0 });
  });

  it("marks a sub-agent the run left unfinished as stopped", () => {
    const list = deriveSubagents(sample(), false);
    expect(list.map((s) => s.status)).toEqual(["done", "stopped"]);
  });

  it("reads a failed report and the older Task tool", () => {
    idx = 0;
    const list = deriveSubagents([
      ev("tool_call", { toolUseId: "t1", tool: "Task", title: "Sub-agent: Fix it", input: { description: "Fix it" } }),
      ev("tool_result", { toolUseId: "t1", output: "It broke", isError: true }),
    ], false);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: "failed", report: "It broke" });
  });

  it("has none in a run without the Agent tool", () => {
    idx = 0;
    expect(deriveSubagents([ev("tool_call", { toolUseId: "x", tool: "Read", input: {} })], true)).toEqual([]);
  });

  it("formats elapsed time", () => {
    expect(elapsed(0, 4_000)).toBe("4s");
    expect(elapsed(0, 125_000)).toBe("2m 05s");
    expect(elapsed(0, 3_780_000)).toBe("1h 03m");
  });
});
