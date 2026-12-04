import { describe, expect, it } from "vitest";
import { OrchReqFrame, newId, type Message, type Thread } from "@homebase/protocol";
import { ago, due, relayed, runOrch } from "../src/hub/orchestrator";
import { queryEntities, readEntity } from "../src/hub/tables";
import { connectConnector, connectDevice, makeHub, mid } from "./helpers";

const AGENTS = [
  { key: "orchestrator", name: "Orchestrator", kind: "claude" as const },
  { key: "claude", name: "Claude agent", kind: "claude" as const },
  { key: "notes", name: "Notes agent", kind: "claude" as const },
];

function setup() {
  const ctx = makeHub();
  const device = connectDevice(ctx.hub, ctx.directory);
  const con = connectConnector(ctx.hub, ctx.directory, AGENTS as any);
  const agentId = (key: string) => ctx.store.get<{ id: string }>("SELECT id FROM agents WHERE key = ?", key)!.id;
  const m = (name: string, args: unknown) => {
    const r: any = ctx.hub.mutate(device, mid(), name, args);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
  };
  const project = (name: string) => {
    const projectId = newId("prj");
    m("project.create", { projectId, name, defaultAgentId: agentId("claude") });
    return projectId;
  };
  const session = (title: string, o: { agent?: string; projectId?: string | null; note?: string } = {}) => {
    const threadId = newId("thr");
    m("thread.create", { threadId, title, agentId: agentId(o.agent ?? "claude"), projectId: o.projectId ?? null });
    if (o.note) m("thread.update", { threadId, note: o.note });
    return threadId;
  };
  const say = (threadId: string, text: string) => m("message.send", { threadId, messageId: newId("msg"), text, source: "text" });
  const ask = (op: string, args: Record<string, unknown> = {}, from = con) => runOrch(ctx.hub, from, op, args, "run_test") as any;
  const audit = (action: string) => ctx.store.all<{ detail: string; actor_id: string }>("SELECT detail, actor_id FROM audit_log WHERE action = ?", action).map((r) => ({ ...JSON.parse(r.detail), by: r.actor_id }));
  return { ...ctx, device, con, agentId, m, project, session, say, ask, audit };
}

describe("the Orchestrator's view of HomeBase", () => {
  it("gives an overview of what needs the owner and leaves its own sessions out", () => {
    const s = setup();
    const social = s.project("Social media");
    s.session("Weekly posts", { projectId: social, note: "Waiting on the photo for Friday" });
    s.session("Hands-free · Dec 4", { agent: "orchestrator" });
    s.m("inbox.capture", { itemId: newId("inb"), title: "Call the printer back", priority: "P1" });
    const o = s.ask("overview");
    expect(o.counts).toMatchObject({ openInbox: 1, urgentInbox: 1, pendingApprovals: 0 });
    expect(o.recentSessions.map((r: any) => r.title)).toEqual(["Weekly posts"]);
    expect(o.recentSessions[0]).toMatchObject({ project: "Social media", agentKey: "claude", leftOff: { from: "note", text: "Waiting on the photo for Friday" } });
    expect(o.projects).toEqual([{ projectId: social, name: "Social media" }]);
    expect(o.agents.map((a: any) => a.key).sort()).toEqual(["claude", "notes"]);
    expect(o.urgentInbox[0]).toMatchObject({ title: "Call the printer back", priority: "P1" });
  });

  it("finds sessions by what was said in them, and reads one with its last messages", () => {
    const s = setup();
    const a = s.session("Site fixes");
    s.session("Quarterly taxes");
    s.say(a, "The contact form drops the phone field on mobile");
    const found = s.ask("sessions", { query: "phone field" });
    expect(found.sessions.map((r: any) => r.threadId)).toEqual([a]);
    expect(found.sessions[0].matched).toMatchObject({ in: "message" });
    const one = s.ask("session", { threadId: a });
    expect(one).toMatchObject({ threadId: a, title: "Site fixes", agent: "Claude agent" });
    expect(one.messages.at(-1)).toMatchObject({ role: "user", text: "The contact form drops the phone field on mobile" });
    expect(() => s.ask("session", { threadId: "thr_missing" })).toThrow(/No session/);
  });

  it("lists projects with their sessions, the inbox by urgency and pending approvals with the rule that it cannot decide them", () => {
    const s = setup();
    const p = s.project("Site work");
    s.session("One", { projectId: p });
    s.session("Two", { projectId: p });
    s.m("inbox.capture", { itemId: newId("inb"), title: "Low thing", priority: "P3" });
    s.m("inbox.capture", { itemId: newId("inb"), title: "Urgent thing", priority: "P0" });
    expect(s.ask("projects").projects[0]).toMatchObject({ name: "Site work", sessions: 2, defaultAgent: "claude" });
    expect(s.ask("inbox").items.map((i: any) => i.title)).toEqual(["Urgent thing", "Low thing"]);
    expect(s.ask("inbox", { query: "low" }).items).toHaveLength(1);
    expect(s.ask("approvals").note).toMatch(/cannot approve or deny/);
  });
});

describe("the Orchestrator hands work to other sessions", () => {
  it("sends a relayed brief into an existing session, starts its agent and records who asked", () => {
    const s = setup();
    const t = s.session("Weekly posts");
    const r = s.ask("send", { threadId: t, text: "Draft a post for 2026-12-05 06:00 America/New_York. Draft only." });
    expect(r).toMatchObject({ sent: true, threadId: t, agent: "Claude agent", agentOnline: true });
    const msgs = queryEntities<Message>(s.store, "messages", "WHERE thread_id = ?", t);
    expect(msgs.at(-1)!.text).toBe(relayed("Draft a post for 2026-12-05 06:00 America/New_York. Draft only."));
    expect(msgs.at(-1)!.authorDeviceId).toBe(s.con.id);
    expect(s.con.of("cmd").filter((c) => c.name === "run.start")).toHaveLength(1);
    expect(s.audit("orchestrator.send")).toEqual([expect.objectContaining({ runId: "run_test", agent: "claude", by: s.con.id })]);
  });

  it("starts a new session in a project with the right agent", () => {
    const s = setup();
    const p = s.project("Social media");
    const r = s.ask("start", { agentKey: "claude", title: "Post for Friday", text: "Draft it.", projectId: p });
    const th = readEntity<Thread>(s.store, "threads", r.threadId)!;
    expect(th).toMatchObject({ title: "Post for Friday", projectId: p, agentId: s.agentId("claude") });
    expect(() => s.ask("start", { agentKey: "nobody", title: "x", text: "y" })).toThrow(/No agent/);
  });

  it("never writes into its own sessions or starts itself", () => {
    const s = setup();
    const own = s.session("Hands-free · Dec 4", { agent: "orchestrator" });
    expect(() => s.ask("send", { threadId: own, text: "loop" })).toThrow(/your own sessions/);
    expect(() => s.ask("start", { agentKey: "orchestrator", title: "x", text: "y" })).toThrow(/not to yourself/);
  });

  it("changes and adds inbox items", () => {
    const s = setup();
    const itemId = newId("inb");
    s.m("inbox.capture", { itemId, title: "Renew the domain", priority: "P2" });
    expect(s.ask("inbox_update", { itemId, snoozeMinutes: 60 })).toMatchObject({ status: "snoozed" });
    expect(s.ask("inbox_update", { itemId, status: "done" })).toMatchObject({ status: "done" });
    const added = s.ask("capture", { title: "Pick up the permit", priority: "P1" });
    expect(s.ask("inbox").items.map((i: any) => i.itemId)).toEqual([added.itemId]);
  });

  it("has no way to decide an approval, and asks only from the connector that hosts it", () => {
    const s = setup();
    expect(() => s.ask("approve", { approvalId: "apr_x" })).toThrow(/Unknown operation/);
    const other = connectConnector(s.hub, s.directory, [{ key: "dev", name: "Dev agent", kind: "mock" as const }]);
    expect(() => s.ask("overview", {}, other)).toThrow(/does not host the Orchestrator/);
    expect(() => s.ask("overview", {}, s.device)).toThrow(/Only a connector/);
  });

  it("answers over the socket with orch.res, and an error with its code", () => {
    const s = setup();
    expect(OrchReqFrame.safeParse({ t: "orch.req", id: "q1", op: "overview", args: {} }).success).toBe(true);
    s.hub.onFrame(s.con, { t: "orch.req", id: "q1", op: "overview", args: {} });
    s.hub.onFrame(s.con, { t: "orch.req", id: "q2", op: "send", args: { threadId: "thr_none", text: "hi" } });
    const res = s.con.of("orch.res");
    expect(res[0]).toMatchObject({ id: "q1", ok: true, result: { counts: expect.any(Object) } });
    expect(res[1]).toMatchObject({ id: "q2", ok: false, error: { code: "not_found" } });
  });
});

describe("spoken times", () => {
  const now = Date.UTC(2026, 11, 4, 12);
  it("says how long ago and how long until", () => {
    expect(ago(now - 30_000, now)).toBe("just now");
    expect(ago(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(ago(now - 30 * 3_600_000, now)).toBe("yesterday");
    expect(ago(null, now)).toBeNull();
    expect(due(now + 40 * 60_000, now)).toBe("in 40 min");
    expect(due(now - 2 * 3_600_000, now)).toBe("overdue by 2 h");
    expect(due(now + 30 * 3_600_000, now)).toBe("in 1 day");
  });
});
