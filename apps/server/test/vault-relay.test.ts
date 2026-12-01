import { describe, expect, it } from "vitest";
import { VaultReqFrame } from "@homebase/protocol";
import { connectConnector, connectDevice, makeHub, pairDevice, peer } from "./helpers";

const VAULT = {
  path: "/home/me/vault", files: 3, lastCommitAt: null, lastPushAt: null, pushError: null, externalChanges: { lastSweepAt: null, files: 0 },
  writesSuspended: false, diverged: false, checkedAt: 1,
};

function setup() {
  const ctx = makeHub();
  const device = connectDevice(ctx.hub, ctx.directory);
  const con = connectConnector(ctx.hub, ctx.directory, [{ key: "notes", name: "Notes agent", kind: "claude" as const, vault: VAULT } as any]);
  const agentId = ctx.store.get<{ id: string }>("SELECT id FROM agents WHERE key = 'notes'")!.id;
  const audit = (action: string) => ctx.store.all<{ detail: string; actor_id: string }>("SELECT detail, actor_id FROM audit_log WHERE action = ? ORDER BY at", action)
    .map((r) => ({ ...JSON.parse(r.detail), by: r.actor_id }));
  const weakDevice = () => {
    const d = pairDevice(ctx.directory);
    const p = peer(d.deviceId, "device", false);
    ctx.hub.attachDevice(p, {});
    return p;
  };
  const ask = (from: typeof device, id: string, op: any, args: Record<string, unknown>) => ctx.hub.onFrame(from, { t: "vault.req", id, op, args });
  const answer = (ok: boolean, result?: unknown, error?: string) => ctx.hub.onFrame(con, { t: "vault.response", id: con.of("vault.request").at(-1).id, ok, result, error });
  return { ...ctx, device, con, agentId, audit, weakDevice, ask, answer };
}

describe("the owner's vault writes through the hub", () => {
  it("accepts save and sync on the wire, never create, delete, rename or move", () => {
    for (const op of ["save", "sync"]) expect(VaultReqFrame.safeParse({ t: "vault.req", id: "1", op, args: {} }).success).toBe(true);
    for (const op of ["create", "delete", "rename", "move", "write"]) expect(VaultReqFrame.safeParse({ t: "vault.req", id: "1", op, args: {} }).success).toBe(false);
  });

  it("relays a save and audits the note, device and commit once it is done, never the text", () => {
    const s = setup();
    s.ask(s.device, "s1", "save", { path: "Random notes.md", text: "SECRET NOTE TEXT", baseHash: "h0" });
    expect(s.con.of("vault.request").at(-1)).toMatchObject({ op: "save", args: { path: "Random notes.md", text: "SECRET NOTE TEXT" }, deviceId: s.device.id });
    expect(s.audit("vault.save")).toHaveLength(0); // not before the connector has done it
    s.answer(true, { path: "Random notes.md", text: "SECRET NOTE TEXT", hash: "h1", commit: "abc1234", unchanged: false });
    expect(s.device.of("vault.res").at(-1)).toMatchObject({ id: "s1", ok: true });
    expect(s.audit("vault.save")).toEqual([{ path: "Random notes.md", commit: "abc1234", unchanged: false, by: s.device.id }]);
    const all = s.store.all<{ detail: string }>("SELECT detail FROM audit_log").map((r) => r.detail).join("\n");
    expect(all).not.toContain("SECRET NOTE TEXT");
  });

  it("does not audit a refused save (the note changed meanwhile) and passes the reason on", () => {
    const s = setup();
    s.ask(s.device, "s1", "save", { path: "a.md", text: "x", baseHash: "old" });
    s.answer(false, undefined, "a.md changed since you opened it (in Obsidian or by the agent).");
    expect(s.device.of("vault.res").at(-1)).toMatchObject({ id: "s1", ok: false, error: { message: expect.stringContaining("changed since you opened it") } });
    expect(s.audit("vault.save")).toHaveLength(0);
  });

  it("lets only a device that may approve edit or sync; any device may still read", () => {
    const s = setup();
    const weak = s.weakDevice();
    s.ask(weak, "w1", "save", { path: "a.md", text: "x", baseHash: "h" });
    s.ask(weak, "w2", "sync", {});
    expect(weak.of("vault.res").map((f) => f.error?.code)).toEqual(["forbidden", "forbidden"]);
    expect(s.con.of("vault.request")).toHaveLength(0);
    s.ask(weak, "r1", "read", { path: "a.md" });
    expect(s.con.of("vault.request").at(-1)).toMatchObject({ op: "read" });
  });

  it("audits a sync with what it committed and whether it pushed", () => {
    const s = setup();
    s.ask(s.device, "y1", "sync", {});
    s.answer(true, { committed: 2, pushed: true, vault: VAULT });
    expect(s.audit("vault.sync")).toEqual([{ committed: 2, pushed: true, by: s.device.id }]);
  });

  it("keeps saves of different notes apart: a second note's save does not replace the first", () => {
    const s = setup();
    s.ask(s.device, "a", "save", { path: "a.md", text: "x", baseHash: "h" });
    s.ask(s.device, "b", "save", { path: "b.md", text: "y", baseHash: "h" });
    expect(s.device.of("vault.res")).toHaveLength(0);
    expect(s.con.of("vault.request")).toHaveLength(2);
  });
});
