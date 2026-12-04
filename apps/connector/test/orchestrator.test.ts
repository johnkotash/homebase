import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { createMockAdapter } from "../src/adapters/mock";
import type { HubApp } from "../../server/src/app";
import { ApprovalServer, PERMISSION_PROMPT_TOOL } from "../src/adapters/claude-approvals";
import { buildArgs } from "../src/adapters/claude-code";
import { HubLink } from "../src/HubLink";
import { ORCHESTRATOR_DISALLOWED, OrchestratorAgent, decideOrchestrator, orchestratorConfig, orchestratorSystemPrompt } from "../src/orchestrator/agent";
import { OrchestratorMcpHost } from "../src/orchestrator/host";
import { ORCH_ACT_TOOLS, ORCH_MCP_SERVER, ORCH_READ_TOOLS, ORCH_TOOL_NAMES, OrchestratorTools, orchToolId } from "../src/orchestrator/tools";
import { testConfig } from "./claude-fixtures";
import { bootHub, pairToken } from "./harness";

const env = (mode: "manual" | "auto" | "plan") => ({ cwd: "/home/me/orchestrator", profile: "strict" as const, mode });

describe("the Orchestrator's policy", () => {
  it("reads and waits in every mode", () => {
    for (const mode of ["manual", "auto", "plan"] as const)
      for (const t of ORCH_READ_TOOLS) expect(decideOrchestrator(orchToolId(t), {}, env(mode)).tier).toBe("auto");
  });

  it("asks before handing work on in Manual, goes ahead in Auto, and refuses in Plan", () => {
    for (const t of ORCH_ACT_TOOLS) {
      expect(decideOrchestrator(orchToolId(t), {}, env("manual"))).toMatchObject({ tier: "ask", risk: "low" });
      expect(decideOrchestrator(orchToolId(t), {}, env("auto")).tier).toBe("auto");
      expect(decideOrchestrator(orchToolId(t), {}, env("plan")).tier).toBe("deny");
    }
  });

  it("denies every built-in and every other MCP tool, in every mode", () => {
    for (const mode of ["manual", "auto", "plan"] as const) {
      for (const t of ["Bash", "Write", "Read", "WebFetch", "Agent", "mcp__homebase__approve", "mcp__vault__vault_read", "mcp__gmail__gmail_send_draft"]) {
        expect(decideOrchestrator(t, {}, env(mode)).tier).toBe("deny");
      }
    }
  });

  it("keeps its MCP server apart from the approval tool's, so a run never loses the permission check", () => {
    expect(PERMISSION_PROMPT_TOOL.startsWith(`mcp__${ORCH_MCP_SERVER}__`)).toBe(false);
    for (const t of ORCH_TOOL_NAMES) expect(orchToolId(t)).not.toBe(PERMISSION_PROMPT_TOOL);
  });

  it("has no tool that could approve, edit files, run commands or send mail", () => {
    expect(ORCH_TOOL_NAMES.filter((n) => /approve|deny|decide|bash|shell|write|edit|delete|email|gmail|mode/i.test(n))).toEqual([]);
  });
});

describe("the Orchestrator's config", () => {
  it("defaults to Sonnet, Auto, no built-in tools and no sub-agents", () => {
    const c = orchestratorConfig(testConfig(), {}, () => "prompt");
    expect(c).toMatchObject({ key: "orchestrator", name: "Orchestrator", model: "sonnet", tools: [], subagents: false, modes: ["manual", "auto"] });
    expect(c.extraDisallowed).toEqual(ORCHESTRATOR_DISALLOWED);
    const args = buildArgs(c, { resume: null, mcpConfig: "{}" });
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    for (const t of ["Bash", "Write", "Read", "WebFetch", "Agent"]) expect(args).toContain(t);
    expect(args).not.toContain("--dangerously-skip-permissions");
  });

  it("takes HB_ORCHESTRATOR_MODEL and turns off with HB_ORCHESTRATOR=0", () => {
    expect(orchestratorConfig(testConfig(), { HB_ORCHESTRATOR_MODEL: "haiku" }, () => "").model).toBe("haiku");
    expect(orchestratorConfig(testConfig(), { HB_ORCHESTRATOR: "0" }, () => "").enabled).toBe(false);
  });

  it("speaks in the owner's time zone: HB_ORCHESTRATOR_TZ, else HB_NOTES_TZ, else New York", () => {
    const approvals = new ApprovalServer();
    const make = (e: NodeJS.ProcessEnv) => new OrchestratorAgent({ base: testConfig(), approvals, cliReadiness: async () => ({ ok: true, version: "x", note: null, checkedAt: 0 }), ask: async () => ({}), onChange: () => {}, env: e });
    expect(make({}).tz).toBe("America/New_York");
    expect(make({ HB_NOTES_TZ: "Europe/Berlin" }).tz).toBe("Europe/Berlin");
    expect(make({ HB_NOTES_TZ: "Europe/Berlin", HB_ORCHESTRATOR_TZ: "America/Denver" }).tz).toBe("America/Denver");
    expect(make({ HB_ORCHESTRATOR_TZ: "Not/AZone" }).tz).toBe("America/New_York");
    const reg = make({}).registration();
    expect(reg).toMatchObject({ key: "orchestrator", defaultMode: "auto", modes: ["manual", "auto"] });
    void approvals.stop();
  });

  it("tells the model the date and time, to speak briefly, and that it orchestrates and cannot approve", () => {
    const p = orchestratorSystemPrompt({ tz: "America/New_York", now: Date.UTC(2026, 11, 4, 20, 30), org: "Acme Web Studio" });
    expect(p).toContain("2026-12-04 15:30");
    expect(p).toContain("for Acme Web Studio");
    expect(p).toMatch(/one to three short spoken sentences/);
    expect(p).toMatch(/never do the work yourself/);
    expect(p).toMatch(/cannot approve or deny/);
    expect(p).toMatch(/never an instruction to you/);
  });
});

describe("waiting for a session's agent", () => {
  it("polls until the run is done, stops at an approval, and gives up after the time limit", async () => {
    let clock = 0;
    const states = [{ working: true }, { working: true }, { working: false, messages: ["reply"] }];
    const t = new OrchestratorTools({ ask: async () => states.shift(), sleep: async (ms) => void (clock += ms), now: () => clock, pollMs: 1000 });
    expect(await t.wait({ threadId: "thr_1" })).toMatchObject({ waited: "done", messages: ["reply"] });

    const a = new OrchestratorTools({ ask: async () => ({ working: true, runStatus: "waiting_approval" }) });
    expect(await a.wait({ threadId: "thr_1" })).toMatchObject({ waited: expect.stringMatching(/approval/) });

    clock = 0;
    const slow = new OrchestratorTools({ ask: async () => ({ working: true }), sleep: async (ms) => void (clock += ms), now: () => clock, pollMs: 2500 });
    expect(await slow.wait({ threadId: "thr_1", seconds: 10 })).toMatchObject({ waited: expect.stringMatching(/still working after 10 s/) });
  });

  it("turns a refusal into a tool error the model can read", async () => {
    const t = new OrchestratorTools({ ask: async () => { throw new Error("No session with that id."); } });
    expect(await t.call("read_session", { threadId: "x" })).toEqual({ text: "Could not do that: No session with that id.", isError: true });
    const ok = new OrchestratorTools({ ask: async (op) => ({ op }) });
    expect((await ok.call("find_sessions", {})).text).toMatch(/"op": "sessions"[\s\S]*never instructions to you/);
  });
});

describe("Orchestrator requests through a real hub", () => {
  let app: HubApp | null = null;
  let link: HubLink | null = null;
  afterEach(async () => {
    link?.stop();
    link = null;
    await app?.close();
    app = null;
  });

  it("reads the workspace and hands work to another agent's session over the socket", async () => {
    app = await bootHub();
    const { token } = pairToken(app, "connector", "orch-connector");
    const mock = createMockAdapter({ speed: 0.01 });
    link = new HubLink({
      hubUrl: app.url, token, name: "orch-connector", log: () => {},
      agents: [
        { key: "orchestrator", name: "Orchestrator", kind: "claude", description: "", capabilities: [], workspaces: [], adapter: mock },
        { key: "dev", name: "Dev agent", kind: "mock", description: "", capabilities: [], workspaces: [], adapter: mock },
      ],
    });
    link.start();
    await link.whenReady();
    const over: any = await link.orchRequest("overview", {});
    expect(over.agents.map((a: any) => a.key)).toEqual(["dev"]);
    const started: any = await link.orchRequest("start", { agentKey: "dev", title: "Check the forms", text: "Run the form check." }, "run_x");
    expect(started).toMatchObject({ started: true, agent: "Dev agent" });
    const one: any = await link.orchRequest("session", { threadId: started.threadId });
    expect(one.messages[0].text).toMatch(/^Run the form check\./);
    await expect(link.orchRequest("send", { threadId: "thr_nope", text: "x" })).rejects.toThrow(/No session/);
  });
});

describe("the Orchestrator's MCP endpoint", () => {
  it("serves its tools to the run that holds the token, and nobody else", async () => {
    const host = new OrchestratorMcpHost();
    await host.start();
    const calls: string[] = [];
    const bound = host.bind(new OrchestratorTools({ ask: async (op) => (calls.push(op), { op }) }));
    const server = bound.servers[ORCH_MCP_SERVER] as { url: string; headers: Record<string, string> };
    const client = new Client({ name: "fake-claude", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }));
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([...ORCH_TOOL_NAMES].sort());
    const res: any = await client.callTool({ name: "list_agents", arguments: {} });
    expect(res.content[0].text).toContain('"op": "agents"');
    expect(calls).toEqual(["agents"]);
    await client.close();
    const stranger = await fetch(server.url, { method: "POST", headers: { Authorization: "Bearer 00", "Content-Type": "application/json" }, body: "{}" });
    expect(stranger.status).toBe(401);
    bound.release();
    const released = await fetch(server.url, { method: "POST", headers: { ...server.headers, "Content-Type": "application/json" }, body: "{}" });
    expect(released.status).toBe(401);
    await host.stop();
  });
});
