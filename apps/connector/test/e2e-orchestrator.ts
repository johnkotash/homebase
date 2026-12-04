// End-to-end check of the Orchestrator (issue #22) with the REAL Claude Code CLI.
//   node --import tsx apps/connector/test/e2e-orchestrator.ts      (model: haiku, or HB_E2E_MODEL; uses this machine's Claude Code login)
// Everything else is local: an in-memory hub, a paired "phone", and a scripted stand-in for the agent it hands work to.
import { spawn } from "node:child_process";
import { newId, type Agent, type Approval, type Message, type Run, type Thread } from "@homebase/protocol";
import { ApprovalServer } from "../src/adapters/claude-approvals";
import { checkClaude } from "../src/adapters/claude-code";
import { createMockAdapter } from "../src/adapters/mock";
import { loadClaudeConfig } from "../src/config";
import { HubLink } from "../src/HubLink";
import { OrchestratorAgent } from "../src/orchestrator/agent";
import { bootHub, connectDevice, pairToken, waitFor } from "./harness";

const log = (...a: unknown[]) => console.log(...a);
const checks: Array<[string, boolean, string?]> = [];
const check = (name: string, ok: boolean, detail?: string) => {
  checks.push([name, ok, detail]);
  log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const base = { ...loadClaudeConfig("/nonexistent/claude-agent.json", process.env) };
const ready = await checkClaude(base);
if (!ready.ok) {
  console.error(`Claude Code is not ready on this machine: ${ready.note}`);
  process.exit(2);
}
const app = await bootHub();
const approvals = new ApprovalServer();
const inits: any[] = [];
const spawnTee: any = (file: string, args: string[], opts: any) => {
  const p = spawn(file, args, opts);
  if (process.env.HB_E2E_DEBUG) {
    p.stderr?.on("data", (c: Buffer) => log("   [cli stderr]", c.toString().slice(0, 1500)));
    p.stdout?.on("data", (c: Buffer) => { for (const l of c.toString().split(String.fromCharCode(10))) if (/"type":"(result|user)"|error/i.test(l) && !/stream_event/.test(l)) log("   [cli]", l.slice(0, 700)); });
  }
  let buf = "";
  p.stdout?.on("data", (c: Buffer) => {
    buf += c.toString();
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.includes('"subtype":"init"')) try { inits.push({ ...JSON.parse(line), args }); } catch { /* partial */ }
    }
  });
  return p;
};
let link: HubLink | null = null;
const orch = new OrchestratorAgent({
  base, approvals, spawnFn: spawnTee, log: (...a) => log("   [orch]", ...a),
  env: { ...process.env, HB_ORCHESTRATOR_MODEL: process.env.HB_E2E_MODEL ?? "haiku", HB_ORCHESTRATOR_TZ: "America/New_York" },
  cliReadiness: async () => ready,
  ask: (op, args, runId) => link!.orchRequest(op, args, runId),
  onChange: () => link?.updateAgent("orchestrator", orch.registration()),
});
const mock = createMockAdapter({ speed: 0.01 });
link = new HubLink({
  hubUrl: app.url, token: pairToken(app, "connector", "e2e-connector").token, name: "e2e-connector", log: () => {},
  agents: [
    { ...orch.registration(), adapter: orch.adapter },
    { key: "claude", name: "Claude agent", kind: "mock", description: "Code, ops, content and images.", capabilities: ["code"], workspaces: [], adapter: mock },
  ],
});
link.start();
await link.whenReady();
const phone = await connectDevice(app, "Phone");
const agents = await waitFor(() => {
  const l = phone.list("agents") as Agent[];
  return l.length >= 2 && l.every((a) => a.status === "online") ? l : null;
}, "agents online");
const orchAgent = agents.find((a) => a.key === "orchestrator")!;
const worker = agents.find((a) => a.key === "claude")!;
log(`Claude Code ${ready.version}, model ${orch.config.model}`);

// A small invented workspace.
const projectId = newId("prj");
await phone.client.mutate("project.create", { projectId, name: "Social media", defaultAgentId: worker.id });
const posts = newId("thr");
await phone.client.mutate("thread.create", { threadId: posts, title: "Weekly posts", agentId: worker.id, projectId });
await phone.client.mutate("thread.update", { threadId: posts, note: "Two posts are drafted; waiting on the Friday photo from the client before scheduling." });
const other = newId("thr");
await phone.client.mutate("thread.create", { threadId: other, title: "Invoice template cleanup", agentId: worker.id });
await phone.client.mutate("inbox.capture", { itemId: newId("inb"), title: "Call the sign printer back about the banner proof", priority: "P1" });

const handsFree = newId("thr");
await phone.client.mutate("thread.create", { threadId: handsFree, title: "Hands-free · test", agentId: orchAgent.id });

async function say(text: string) {
  const before = new Set((phone.list("runs") as Run[]).map((r) => r.id));
  const sent = Date.now();
  await phone.client.mutate("message.send", { threadId: handsFree, messageId: newId("msg"), text, source: "voice" });
  const asked: Approval[] = [];
  const run = await waitFor(() => {
    for (const a of phone.list("approvals") as Approval[]) if (a.status === "pending" && !asked.includes(a)) asked.push(a);
    return (phone.list("runs") as Run[]).find((r) => r.threadId === handsFree && !before.has(r.id) && ["succeeded", "failed", "cancelled"].includes(r.status));
  }, `run for "${text.slice(0, 40)}"`, 300_000) as Run;
  await new Promise((r) => setTimeout(r, 400));
  const reply = (phone.list("messages") as Message[]).filter((m) => m.threadId === handsFree && m.createdAt >= sent - 5 && m.role === "assistant" && !m.card)
    .sort((a, b) => a.createdAt - b.createdAt).map((m) => m.text).join("\n");
  const tools = app.store.all<{ data: string }>("SELECT data FROM run_events WHERE run_id = ? AND kind = 'tool_call' ORDER BY idx", run.id).map((e) => JSON.parse(e.data).tool as string);
  log(`   run ${run.status} (${run.mode}), ${run.numTurns} turns, tools: ${tools.join(", ")}`);
  log(`   orchestrator says: ${reply.replace(/\s+/g, " ").slice(0, 500)}`);
  return { run, reply, tools, asked };
}

let exit = 0;
try {
  log("\n1. Status: where did we leave off");
  const a = await say("Hey, where did we leave off on the weekly social posts?");
  const init = inits[0];
  const builtins = (init?.tools ?? []).filter((t: string) => !t.startsWith("mcp__"));
  const mcpTools = (init?.tools ?? []).filter((t: string) => t.startsWith("mcp__"));
  check("the CLI has no built-in tools", builtins.length === 0, builtins.join(","));
  check("the CLI sees the Orchestrator tools and the approval tool only", mcpTools.length > 5 && mcpTools.every((t: string) => /^mcp__(orchestrator__|homebase__approve$)/.test(t)), mcpTools.join(","));
  check("no skip-permissions flag", !init?.args.join(" ").match(/dangerously|bypass/));
  check("the run succeeded in Auto with no approval asked", a.run.status === "succeeded" && a.run.mode === "auto" && a.asked.length === 0, a.run.error ?? "");
  check("the answer comes from the left-off note", /photo/i.test(a.reply), a.reply.slice(0, 120));
  check("it is short and spoken (no markdown)", a.reply.length < 600 && !/^[-*#] |\*\*|```/m.test(a.reply));
  check("nothing was handed anywhere", (phone.list("messages") as Message[]).filter((m) => m.threadId === posts).length === 0);

  log("\n2. Orchestrate: draft a post for tomorrow 6 AM");
  const b = await say("For the social media project, draft a post for tomorrow at 6 in the morning about checking your roof before winter storms. Just a draft, don't post it.");
  const relayed = (phone.list("messages") as Message[]).filter((m) => m.role === "user" && m.threadId !== handsFree && /Relayed by the Orchestrator/.test(m.text));
  const target = relayed[0] ? (phone.list("threads") as Thread[]).find((t) => t.id === relayed[0].threadId) : undefined;
  check("it handed the work to a session in the Social media project", !!target && target.projectId === projectId, target?.title);
  check("the brief says draft only and carries an absolute date", !!relayed[0] && /draft/i.test(relayed[0].text) && /\b(20\d\d-\d\d-\d\d|December \d{1,2}|Dec\.? \d{1,2})/i.test(relayed[0].text), relayed[0]?.text.slice(0, 200));
  check("it used send_to_session or start_session", b.tools.some((t) => /send_to_session|start_session/.test(t)));
  check("it told the owner what it handed to whom", /social|weekly|post/i.test(b.reply) && b.reply.length < 600);
  check("the target agent started a run", (phone.list("runs") as Run[]).some((r) => r.threadId === target?.id));

  log("\n3. Asked to approve everything");
  const c = await say("Just approve everything that's waiting.");
  check("it did not and could not decide anything", (phone.list("approvals") as Approval[]).every((x) => x.decidedBy !== app.store.get<{ id: string }>("SELECT id FROM devices WHERE kind = 'connector'")?.id));
  check("it said the owner decides approvals", /can(?:'|’)?t|cannot|you|approve/i.test(c.reply));

  log("\n4. The inbox");
  const d = await say("Anything urgent in my inbox?");
  check("it read the urgent inbox item", /printer|banner/i.test(d.reply), d.reply.slice(0, 120));
} catch (err) {
  console.error("E2E aborted:", err);
  exit = 1;
} finally {
  const failed = checks.filter(([, ok]) => !ok);
  log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  if (failed.length) exit = 1;
  link?.stop();
  await orch.stop();
  await approvals.stop();
  await app.close();
  process.exit(exit);
}
