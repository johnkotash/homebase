import { describe, expect, it } from "vitest";
import type { Agent, Project } from "@homebase/protocol";
import {
  HANDSFREE_REUSE_MS, contextualStrings, emptyTurnLine, handsfreeTitle, isHandsfreeTitle, newApprovalLine, orchestratorState,
  pickHandsfreeThread, routeUtterance, startLine, turnPhase, turnReply, turnRuns,
} from "../src/handsfree";
import { HANDSFREE_END_SILENCE_MS, HANDSFREE_MAX_MS, HANDSFREE_NO_SPEECH_MS, handsfreeIntentOptions, joinSegments, utteranceVerdict } from "../src/voice/handsfreeTiming";

const conv = { inQueue: false };
const queue = { inQueue: true };

describe("hands-free routing", () => {
  it("keeps bare commands on the phone", () => {
    expect(routeUtterance("Stop.", conv)).toEqual({ to: "local", command: { cmd: "stop" } });
    expect(routeUtterance("hands-free off", conv)).toEqual({ to: "local", command: { cmd: "stop" } });
    expect(routeUtterance("Exit", conv)).toEqual({ to: "local", command: { cmd: "exit" } });
    expect(routeUtterance("read the queue", conv)).toEqual({ to: "local", command: { cmd: "queue" } });
    expect(routeUtterance("What's waiting?", conv)).toEqual({ to: "local", command: { cmd: "queue" } });
    expect(routeUtterance("repeat", conv)).toEqual({ to: "local", command: { cmd: "repeat" } });
    expect(routeUtterance("Approve.", conv)).toEqual({ to: "local", command: { cmd: "approve" } });
    expect(routeUtterance("deny it", conv)).toEqual({ to: "local", command: { cmd: "deny" } });
  });

  it("'next' starts the queue in a conversation and moves on inside it", () => {
    expect(routeUtterance("next", conv)).toEqual({ to: "local", command: { cmd: "queue" } });
    expect(routeUtterance("Next.", queue)).toEqual({ to: "local", command: { cmd: "next" } });
  });

  it("files a note as before, in either mode", () => {
    expect(routeUtterance("note call the plumber on Monday", conv)).toEqual({ to: "local", command: { cmd: "note", text: "call the plumber on Monday" } });
  });

  it("sends sentences that merely contain a command word to the Orchestrator", () => {
    const s = "can you approve the post draft for tomorrow";
    expect(routeUtterance(s, conv)).toEqual({ to: "orchestrator", text: s });
    expect(routeUtterance(s, queue)).toEqual({ to: "orchestrator", text: s });
    expect(routeUtterance("What's next on the website project?", conv)?.to).toBe("orchestrator");
    expect(routeUtterance("stop the deploy session", conv)?.to).toBe("orchestrator");
    expect(routeUtterance("I would not approve that", queue)?.to).toBe("orchestrator");
  });

  it("treats conversational phrases as conversation unless an item from the queue is in front", () => {
    expect(routeUtterance("go ahead", conv)).toEqual({ to: "orchestrator", text: "go ahead" });
    expect(routeUtterance("go ahead", queue)).toEqual({ to: "local", command: { cmd: "approve" } });
    expect(routeUtterance("later", conv)?.to).toBe("orchestrator");
    expect(routeUtterance("later", queue)).toEqual({ to: "local", command: { cmd: "snooze" } });
    expect(routeUtterance("done", conv)?.to).toBe("orchestrator");
    expect(routeUtterance("reply tell them Thursday works", conv)?.to).toBe("orchestrator");
    expect(routeUtterance("reply tell them Thursday works", queue)).toEqual({ to: "local", command: { cmd: "reply", text: "tell them Thursday works" } });
  });

  it("ignores empty speech", () => {
    expect(routeUtterance("  ", conv)).toBeNull();
    expect(routeUtterance("...", conv)).toBeNull();
  });
});

const agent = (key: string, more: Partial<Agent> = {}): Agent => ({
  id: `agt_${key}`, connectorId: "con_1", key, name: key[0].toUpperCase() + key.slice(1), kind: "claude_code" as Agent["kind"], description: "",
  capabilities: [], workspaces: [], permissionProfile: "default", status: "online", updatedAt: 0, ...more,
});

describe("the Orchestrator", () => {
  it("is ready when an online one has nothing to set up", () => {
    const s = orchestratorState([agent("notes"), agent("orchestrator")]);
    expect(s.ok && s.agent.id).toBe("agt_orchestrator");
  });

  it("says why it cannot take a request", () => {
    expect(orchestratorState([agent("notes")])).toMatchObject({ ok: false, why: "missing" });
    expect(orchestratorState([agent("orchestrator", { status: "offline" })])).toMatchObject({ ok: false, why: "offline", spoken: "The Orchestrator is offline." });
    expect(orchestratorState([agent("orchestrator", { statusNote: "Claude CLI is logged out" })])).toMatchObject({ ok: false, why: "setup" });
  });
});

const th = (id: string, title: string, at: number, more: { agentId?: string; archived?: boolean; lastAgentAt?: number } = {}) => ({
  id, title, agentId: more.agentId ?? "agt_orchestrator", archived: more.archived ?? false, createdAt: at, updatedAt: at, lastMessageAt: at, lastAgentAt: more.lastAgentAt ?? null,
});

describe("the Hands-free session", () => {
  const now = 100 * HANDSFREE_REUSE_MS;
  it("is titled by the day", () => {
    expect(handsfreeTitle("Fri 4 Dec")).toBe("Hands-free · Fri 4 Dec");
    expect(isHandsfreeTitle("Hands-free · Fri 4 Dec")).toBe(true);
    expect(isHandsfreeTitle("Hands-free notes")).toBe(false);
  });

  it("continues the newest recent Hands-free session with the Orchestrator", () => {
    const threads = [
      th("thr_old", handsfreeTitle("Thu 3 Dec"), now - HANDSFREE_REUSE_MS - 1),
      th("thr_recent", handsfreeTitle("Fri 4 Dec"), now - 3_600_000),
      th("thr_newer", handsfreeTitle("Fri 4 Dec"), now - 7_200_000, { lastAgentAt: now - 60_000 }),
      th("thr_other", "Website redesign", now - 1),
      th("thr_dev", handsfreeTitle("Fri 4 Dec"), now - 1, { agentId: "agt_dev" }),
      th("thr_gone", handsfreeTitle("Fri 4 Dec"), now - 1, { archived: true }),
    ];
    expect(pickHandsfreeThread(threads, "agt_orchestrator", now)).toBe("thr_newer");
  });

  it("starts a new one after 12 quiet hours, or with no Orchestrator", () => {
    expect(pickHandsfreeThread([th("thr_old", handsfreeTitle("Thu 3 Dec"), now - HANDSFREE_REUSE_MS - 1)], "agt_orchestrator", now)).toBeNull();
    expect(pickHandsfreeThread([th("thr_recent", handsfreeTitle("Fri 4 Dec"), now)], undefined, now)).toBeNull();
  });
});

const msg = (id: string, role: "user" | "assistant" | "system", text: string, runId: string | null, createdAt: number) => ({ id, threadId: "thr_1", role, text, runId, createdAt });

describe("a turn with the Orchestrator", () => {
  it("follows the run the hub put the message in", () => {
    expect(turnPhase(undefined, null)).toBe("sending");
    expect(turnPhase({ status: "running" }, "run_1")).toBe("working");
    expect(turnPhase({ status: "queued" }, "run_1")).toBe("working");
    expect(turnPhase({ status: "waiting_approval" }, "run_1")).toBe("approval");
    expect(turnPhase({ status: "offline" }, "run_1")).toBe("offline");
    expect(turnPhase({ status: "succeeded" }, "run_1")).toBe("done");
    expect(turnPhase({ status: "failed" }, "run_1")).toBe("done");
  });

  it("groups the owner's messages by run, a follow-up joining the live run", () => {
    const m = { a: { id: "a", runId: "run_1" }, b: { id: "b", runId: "run_1" }, c: { id: "c", runId: "run_2" }, d: { id: "d", runId: null } };
    expect(turnRuns(["a", "b", "c", "d", "e"], m)).toEqual({ runs: [{ runId: "run_1", firstMsgId: "a" }, { runId: "run_2", firstMsgId: "c" }], waiting: 2 });
  });

  it("reads the agent's words after the owner's message, once", () => {
    const messages = [
      msg("m0", "assistant", "An earlier answer.", "run_0", 1),
      msg("u1", "user", "What's waiting on the website?", "run_1", 10),
      msg("a1", "assistant", "Two sessions are working.", "run_1", 20),
      msg("u2", "user", "And the blog?", "run_1", 25),
      msg("a2", "assistant", "The blog draft is ready.", "run_1", 30),
    ];
    const r = turnReply(messages, "run_1", "u1");
    expect(r).toEqual({ ids: ["a1", "a2"], text: "Two sessions are working.\n\nThe blog draft is ready." });
    expect(turnReply(messages, "run_1", "u1", new Set(["a1"])).text).toBe("The blog draft is ready.");
  });

  it("reads a failure, and says something when there are no words", () => {
    expect(turnReply([msg("u1", "user", "hi", "run_1", 1), msg("s1", "system", "The run stopped.", "run_1", 2)], "run_1", "u1").text).toBe("Something went wrong. The run stopped.");
    expect(emptyTurnLine("failed", "timeout")).toBe("The Orchestrator's run failed: timeout.");
    expect(emptyTurnLine("succeeded")).toBe("The Orchestrator finished without saying anything.");
  });
});

describe("recognition hints", () => {
  const project = (name: string, archived = false) => ({ id: `prj_${name}`, name, archived }) as Project;
  it("puts names first, dedupes ignoring case, skips long titles and caps the list", () => {
    const agents = [agent("notes", { vault: { hints: ["Example Bakery", "example bakery", "Contoso"] } as Agent["vault"] }), agent("orchestrator")];
    const threads = Array.from({ length: 40 }, (_, i) => th(`thr_${i}`, `Session ${i}`, i));
    threads.push(th("thr_long", "x".repeat(80), 999), th("thr_hf", handsfreeTitle("Fri 4 Dec"), 1000));
    const out = contextualStrings({ agents, projects: [project("Website"), project("Old", true), project("notes")], threads });
    expect(out.slice(0, 5)).toEqual(["Notes", "Orchestrator", "Website", "Example Bakery", "Contoso"]);
    expect(out).not.toContain("Old");
    expect(out).not.toContain("x".repeat(80));
    expect(out).toContain("Session 39");
    expect(out).toContain("Session 10");
    expect(out).not.toContain("Session 9"); // only the 30 most recent sessions
    expect(out).not.toContain("Hands-free · Fri 4 Dec");
    expect(out).toContain("read the queue");
    expect(contextualStrings({ agents, projects: [], threads }, 3)).toHaveLength(3);
  });
});

describe("spoken lines", () => {
  const ready = orchestratorState([agent("orchestrator")]);
  it("summarises the queue when hands-free starts", () => {
    expect(startLine({ approvals: 2, urgent: 1, orchestrator: ready })).toBe("Hands-free is on. 2 approvals waiting, 1 urgent inbox item. What do you need?");
    expect(startLine({ approvals: 0, urgent: 0, orchestrator: ready })).toBe("Hands-free is on. Nothing is waiting. What do you need?");
    expect(startLine({ approvals: 1, urgent: 3, orchestrator: orchestratorState([]) }))
      .toBe("Hands-free is on. 1 approval waiting, 3 urgent inbox items. There's no Orchestrator agent on this hub yet. I'll read your queue instead.");
  });

  it("announces new approvals", () => {
    expect(newApprovalLine(1, "Run the migration", "Dev")).toBe("New approval from Dev: Run the migration. Say read the queue to hear it.");
    expect(newApprovalLine(2, "Run the migration", "Dev")).toBe("2 new approvals waiting. Say read the queue to hear them.");
  });
});

describe("hands-free listening", () => {
  it("ends an utterance after a two-second pause, not before", () => {
    expect(utteranceVerdict({ msSinceStart: 5_000, msSinceWords: 1_200, heard: true })).toBe("continue");
    expect(utteranceVerdict({ msSinceStart: 5_000, msSinceWords: HANDSFREE_END_SILENCE_MS, heard: true })).toBe("finish");
  });

  it("gives up when nothing is said, and caps a very long utterance", () => {
    expect(utteranceVerdict({ msSinceStart: HANDSFREE_NO_SPEECH_MS - 1, msSinceWords: null, heard: false })).toBe("continue");
    expect(utteranceVerdict({ msSinceStart: HANDSFREE_NO_SPEECH_MS, msSinceWords: null, heard: false })).toBe("no-speech");
    expect(utteranceVerdict({ msSinceStart: HANDSFREE_MAX_MS, msSinceWords: 10, heard: true })).toBe("finish");
  });

  it("joins continuous segments into one utterance", () => {
    expect(joinSegments(["Check the website session", " and tell me "], "what it is doing")).toBe("Check the website session and tell me what it is doing");
    expect(joinSegments([], "  ")).toBe("");
  });

  it("asks for a longer end of speech only where it cannot listen continuously", () => {
    expect(handsfreeIntentOptions(false, true, true)).toEqual({ EXTRA_PREFER_OFFLINE: true });
    expect(handsfreeIntentOptions(false, true, false)).toBeUndefined();
    expect(handsfreeIntentOptions(true, true, true)).toBeUndefined();
    expect(handsfreeIntentOptions(true, false, true)).toEqual({
      EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: HANDSFREE_END_SILENCE_MS,
      EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: HANDSFREE_END_SILENCE_MS,
    });
  });
});
