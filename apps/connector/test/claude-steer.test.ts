import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunEventKind } from "@homebase/protocol";
import { ApprovalServer } from "../src/adapters/claude-approvals";
import { createClaudeCodeAdapter, interruptLine } from "../src/adapters/claude-code";
import type { RunContext } from "../src/adapters/types";
import { fakeClaude, testConfig, type FakeCall } from "./claude-fixtures";

// A message the owner sends while the Claude agent is working ("steering"): the connector interrupts the turn at the
// next step (or at once) through the CLI's stream-json interrupt, then continues the same session with the message.

const SESSION = "306b18cd-e629-4f05-80d2-39435a768c6a";
const dirs: string[] = [];
const servers: ApprovalServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function adapterFor(fake: ReturnType<typeof fakeClaude>) {
  const d = mkdtempSync(join(tmpdir(), "hb-steer-"));
  dirs.push(d);
  const approvals = new ApprovalServer();
  servers.push(approvals);
  return createClaudeCodeAdapter({ config: testConfig({ sandboxDir: d }), approvals, spawnFn: fake.spawn, env: {} });
}

function harness(prompt: string) {
  const events: Array<{ kind: RunEventKind; data: any }> = [];
  const statuses: Array<{ status: string; extra: any }> = [];
  const ctx: RunContext = {
    run: { id: "run_steer", agentKey: "claude", threadId: null, prompt, cwd: null, resumeSessionRef: null },
    signal: new AbortController().signal,
    emit: (kind, data) => void events.push({ kind, data }),
    status: (status, extra) => void statuses.push({ status, extra: extra ?? {} }),
    requestApproval: async () => ({ decision: "approve", message: null, answers: null, remember: false }),
  };
  return { ctx, events, statuses };
}

const j = (o: unknown) => JSON.stringify(o);
const init = j({ type: "system", subtype: "init", session_id: SESSION, model: "claude-haiku", apiKeySource: "none", cwd: "/x", tools: [], mcp_servers: [] });
const toolUse = (id: string, name: string, command: string, parent: string | null = null) =>
  j({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id, name, input: { command, description: command } }] } });
const toolResult = (id: string, parent: string | null = null) =>
  j({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
const text = (t: string) => j({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: t }] } });
const interrupted = j({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 2, session_id: SESSION, total_cost_usd: 0.001 });
const success = (r: string, cost: number) => j({ type: "result", subtype: "success", is_error: false, result: r, num_turns: 1, session_id: SESSION, total_cost_usd: cost });

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}
async function until(ok: () => boolean) {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
}
const texts = (h: ReturnType<typeof harness>) => h.events.filter((e) => e.kind === "text").map((e) => e.data.text);

/**
 * Turn 0 runs `npm test` (held open until `step` opens), then `during` runs, then the turn either gets interrupted or
 * goes on to a second step and finishes. Later turns echo what they were given.
 */
function scripted(step: ReturnType<typeof gate>, during: (call: FakeCall) => Promise<void> = async () => {}) {
  let stop: (() => void) | null = null;
  return fakeClaude(async (call, turn) => {
    if (turn > 0) return [text(`got: ${call.inputs[turn]}`), success("got it", 0.003)];
    call.write(init);
    call.write(toolUse("t1", "Bash", "npm test"));
    await step.p;
    // The real CLI stops the turn when the interrupt arrives; without one it goes on to its next step.
    const cut = new Promise<"cut">((r) => (stop = () => r("cut")));
    call.write(toolResult("t1"));
    await during(call);
    const more = new Promise<"more">((r) => setTimeout(() => r("more"), 300));
    if ((await Promise.race([cut, more])) === "cut") return [interrupted];
    return [toolUse("t2", "Bash", "npm run lint"), toolResult("t2"), text("all green"), success("all green", 0.002)];
  }, { onControl: (_c, req) => void (req.request?.subtype === "interrupt" && stop?.()) });
}

describe("a message sent while the Claude agent works", () => {
  it("writes the CLI's interrupt control request", () => {
    expect(JSON.parse(interruptLine("x1"))).toEqual({ type: "control_request", request_id: "x1", request: { subtype: "interrupt" } });
  });

  it('"next" waits for the running step, then interrupts and continues the same session with the message', async () => {
    const step = gate();
    const fake = scripted(step);
    const h = harness("Run the tests");
    const handle = adapterFor(fake).start(h.ctx);
    await until(() => h.events.some((e) => e.kind === "tool_call"));
    handle.input("Use pnpm instead", undefined, "next");
    await new Promise((r) => setTimeout(r, 30));
    expect(fake.calls[0].controls).toHaveLength(0); // npm test is still running: nothing is cut off
    expect(h.events.at(-1)!.data).toMatchObject({ steer: "next", message: "Your new message goes in when the current step finishes: npm test" });
    step.open();
    await handle.done;

    expect(fake.calls).toHaveLength(1); // same process, same session
    expect(fake.calls[0].controls.map((c) => c.request.subtype)).toEqual(["interrupt"]);
    expect(fake.calls[0].inputs).toEqual(["Run the tests", "Use pnpm instead"]);
    expect(h.events.some((e) => e.kind === "error")).toBe(false);
    expect(h.events.find((e) => e.data?.steer === "done")!.data.message).toBe("Turn interrupted · continuing with your new message");
    expect(texts(h)).toEqual(["got: Use pnpm instead"]);
    expect(h.statuses.at(-1)).toMatchObject({ status: "succeeded", extra: { summary: "got it", numTurns: 3 } });
  });

  it('"now" interrupts at once, even mid-step', async () => {
    let cut: (() => void) | null = null;
    const fake = fakeClaude(async (call, turn) => {
      if (turn > 0) return [text("stopped"), success("stopped", 0.002)];
      call.write(init);
      call.write(toolUse("t1", "Bash", "npm run build"));
      await new Promise<void>((r) => (cut = r));
      return [interrupted];
    }, { onControl: () => cut?.() });
    const h = harness("Build it");
    const handle = adapterFor(fake).start(h.ctx);
    await until(() => h.events.some((e) => e.kind === "tool_call"));
    handle.input("Stop, wrong branch", undefined, "now");
    await handle.done;
    expect(fake.calls[0].controls).toHaveLength(1);
    expect(fake.calls[0].inputs).toEqual(["Build it", "Stop, wrong branch"]);
    expect(h.events.find((e) => e.data?.steer === "now")!.data.message).toBe("Stopping the agent's turn for your new message");
    expect(h.statuses.at(-1)!.status).toBe("succeeded");
  });

  it('"next" never cuts off a reply: with no step left to finish, the message goes in after the turn', async () => {
    const hold = gate();
    const fake = fakeClaude(async (call, turn) => {
      if (turn > 0) return [text("second"), success("second", 0.002)];
      call.write(init);
      call.write(text("Writing the summary…"));
      await hold.p;
      return [success("summary", 0.001)];
    });
    const h = harness("Sum it up");
    const handle = adapterFor(fake).start(h.ctx);
    await until(() => h.events.some((e) => e.kind === "text"));
    handle.input("Also list the risks", undefined, "next");
    hold.open();
    await handle.done;
    expect(fake.calls[0].controls).toHaveLength(0);
    expect(fake.calls[0].inputs).toEqual(["Sum it up", "Also list the risks"]);
    expect(texts(h)).toEqual(["Writing the summary…", "second"]);
  });

  it("treats a running sub-agent as one step: its own tool calls finishing are not boundaries", async () => {
    const step = gate();
    const subWorking = gate();
    const fake = scripted(step, async (call) => {
      call.write(toolUse("a1", "Agent", "look around"));
      call.write(toolUse("s1", "Bash", "ls", "a1"));
      call.write(toolResult("s1", "a1"));
      await subWorking.p;
      call.write(toolResult("a1"));
    });
    const h = harness("Investigate");
    const handle = adapterFor(fake).start(h.ctx);
    await until(() => h.events.some((e) => e.kind === "tool_call"));
    step.open();
    await until(() => h.events.some((e) => e.kind === "tool_result" && e.data.parentToolUseId === "a1"));
    handle.input("Check the logs too", undefined, "next");
    await new Promise((r) => setTimeout(r, 30));
    expect(fake.calls[0].controls).toHaveLength(0); // the sub-agent is still working
    subWorking.open();
    await handle.done;
    expect(fake.calls[0].controls).toHaveLength(1);
    expect(fake.calls[0].inputs).toEqual(["Investigate", "Check the logs too"]);
  });

  it("a message without a delivery (an older hub, a job report) still waits for the turn to end", async () => {
    const step = gate();
    const fake = scripted(step);
    const h = harness("Run the tests");
    const handle = adapterFor(fake).start(h.ctx);
    await until(() => h.events.some((e) => e.kind === "tool_call"));
    handle.input("Job finished");
    step.open();
    await handle.done;
    expect(fake.calls[0].controls).toHaveLength(0);
    expect(texts(h)).toEqual(["all green", "got: Job finished"]);
  });
});
