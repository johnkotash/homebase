/**
 * Steering against the real Claude CLI (on `haiku`, a throwaway folder): the agent reads five files one by one; after
 * its first step the owner sends a message with delivery "next". Expected: the connector interrupts after that step and
 * the agent answers the message in the same session.
 *
 * With "approval", the agent is asked to write a file and the message arrives while it waits for that approval: the
 * approval is declined (as the hub does when a message is sent instead) and the message goes in after the declined step.
 *
 *   node --import tsx apps/connector/test/e2e-steer.ts [next|now|approval]
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalServer } from "../src/adapters/claude-approvals";
import { createClaudeCodeAdapter } from "../src/adapters/claude-code";
import { defaultClaudeConfig } from "../src/config";

const scenario = process.argv[2] ?? "next";
const delivery = scenario === "now" ? "now" : "next";
const dir = mkdtempSync(join(tmpdir(), "hb-e2e-steer-"));
for (const n of ["a", "b", "c", "d", "e"]) writeFileSync(join(dir, `${n}.txt`), `file ${n}: ${"lorem ipsum ".repeat(20)}\n`);
const approvals = new ApprovalServer();
const adapter = createClaudeCodeAdapter({
  config: { ...defaultClaudeConfig({}), command: "claude", model: "haiku", sandboxDir: dir, tools: ["Read", "Glob", "Write"], maxTurns: 15 },
  approvals,
});
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
let sent = false;
const handle = adapter.start({
  run: { id: "run_e2e", agentKey: "claude", threadId: null, cwd: null, resumeSessionRef: null,
    prompt: scenario === "approval" ? "Write the word hello into out.txt, then read a.txt and reply with a one-line summary." : "Read a.txt, then b.txt, then c.txt, then d.txt, then e.txt, strictly one Read call per message, never in parallel. Then reply with a one-line summary." },
  signal: new AbortController().signal,
  emit: (kind, data) => {
    if (kind === "text_delta") return;
    log(kind, JSON.stringify(data).slice(0, 160));
    if (kind === "tool_call" && !sent && scenario !== "approval") {
      sent = true;
      log(`>> owner sends a message (${delivery})`);
      handle.input("Change of plan: stop reading files and reply only with the word BANANA.", undefined, delivery);
    }
  },
  status: (s, extra) => log("STATUS", s, JSON.stringify(extra ?? {}).slice(0, 160)),
  requestApproval: async (d) => {
    log("APPROVAL asked:", d.title);
    sent = true;
    log(">> owner sends a message instead of deciding");
    handle.input("Change of plan: do not write anything; reply only with the word BANANA.", undefined, "next");
    // What the hub sends for an approval set aside by a message (apps/server/src/hub/approvals.ts).
    return { decision: "deny", message: "The owner sent you a new message instead of deciding; read it before doing anything else, and ask again only if it still applies.", answers: null, remember: false };
  },
});
await handle.done;
await approvals.stop();
rmSync(dir, { recursive: true, force: true });
