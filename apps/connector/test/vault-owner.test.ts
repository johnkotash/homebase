import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VaultGit } from "../src/vault/git";
import { VaultService, sha256 } from "../src/vault/service";
import { SPOKEN_AT, makeVault, type Fixture } from "./vault-fixture";

// The owner's own edits from the app: saving a note (only over the text they opened) and the Sync button.

describe("the owner's edits to the vault", () => {
  let fx: Fixture | null = null;
  const open: Array<{ stop(): void }> = [];
  afterEach(async () => {
    for (const o of open.splice(0)) o.stop();
    await new Promise((r) => setTimeout(r, 30));
    fx?.cleanup();
    fx = null;
  });

  async function boot() {
    fx = makeVault();
    const git = new VaultGit({ root: fx.repo, sweepMs: 0, pushEveryMs: 0, pushDelayMs: 3_600_000, settleMs: 0 });
    await git.start();
    open.push(git);
    const service = new VaultService({ root: fx.vault, git, tz: "America/New_York", now: () => SPOKEN_AT, watch: false });
    service.start();
    open.push(service);
    return { fx, git, service };
  }

  it("saves a whole note over the text it was opened at, commits it as the owner, and may remove lines", async () => {
    const { fx, git, service } = await boot();
    const opened = service.read({ path: "Random notes.md" });
    const next = "# Rewritten by the owner\n\nShorter now.\n";
    const r = await service.saveOwner({ path: "Random notes.md", text: next, baseHash: opened.hash });
    expect(r).toMatchObject({ path: "Random notes.md", text: next, unchanged: false });
    expect(r.hash).toBe(sha256(next));
    expect(r.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(fx.read("Random notes.md")).toBe(next);
    expect(fx.git("log", "-1", "--format=%an|%s").trim()).toBe("Test Owner|owner: edit Random notes.md (from HomeBase)");
    expect(git.status.writesSuspended).toBe(false); // an owner commit is never treated as the agent removing content
    expect(fx.git("status", "--porcelain").trim()).toBe("");
  });

  it("refuses a save when the note changed since it was opened, and leaves the newer text alone", async () => {
    const { fx, service } = await boot();
    const opened = service.read({ path: "Random notes.md" });
    appendFileSync(join(fx.vault, "Random notes.md"), "typed in Obsidian meanwhile\n");
    const head = fx.git("rev-parse", "HEAD").trim();
    await expect(service.saveOwner({ path: "Random notes.md", text: "mine\n", baseHash: opened.hash })).rejects.toThrow(/changed since you opened it/);
    expect(fx.read("Random notes.md")).toContain("typed in Obsidian meanwhile");
    expect(fx.git("rev-parse", "HEAD").trim()).toBe(head);
  });

  it("keeps the note's line endings and does nothing when the text is the same", async () => {
    const { fx, service } = await boot();
    fx.write("Windows note.md", "# W\r\n\r\nfirst\r\n");
    fx.git("add", "-A");
    fx.git("commit", "-q", "-m", "crlf note");
    service.refresh();
    const opened = service.read({ path: "Windows note.md" });
    expect((await service.saveOwner({ path: "Windows note.md", text: opened.text, baseHash: opened.hash })).unchanged).toBe(true);
    await service.saveOwner({ path: "Windows note.md", text: "# W\n\nfirst\nsecond\n", baseHash: opened.hash });
    expect(fx.read("Windows note.md")).toBe("# W\r\n\r\nfirst\r\nsecond\r\n");
  });

  it("edits only existing notes the vault lists: no new files, no paths outside, no hidden folders", async () => {
    const { fx, service } = await boot();
    fx.write(".obsidian/notes.md", "hidden");
    const any = sha256("x");
    await expect(service.saveOwner({ path: "Brand new.md", text: "x", baseHash: any })).rejects.toThrow(/Only the vault's markdown notes/);
    await expect(service.saveOwner({ path: "../outside.md", text: "x", baseHash: any })).rejects.toThrow(/outside the vault/);
    await expect(service.saveOwner({ path: ".obsidian/notes.md", text: "x", baseHash: sha256("hidden") })).rejects.toThrow(/Only the vault's markdown notes/);
    await expect(service.saveOwner({ path: ".obsidian/app.json", text: "{}", baseHash: any })).rejects.toThrow(/Only the vault's markdown notes/);
  });

  it("Sync commits pending changes as the owner and pushes, never forced", async () => {
    const { fx, git } = await boot();
    appendFileSync(join(fx.vault, "Random notes.md"), "typed in Obsidian a second ago\n");
    fx.write("Fresh idea.md", "# Fresh\n");
    const r = await git.syncNow();
    expect(r).toMatchObject({ committed: 2, pushed: true });
    expect(r.status).toMatchObject({ unpushed: 0, diverged: false, pushError: null });
    expect(fx.remoteGit("log", "-1", "--format=%an|%s", "main").trim()).toBe("Test Owner|owner: sync from HomeBase (2 files)");
    expect(await git.syncNow()).toMatchObject({ committed: 0, pushed: true });
  });

  it("Sync fast-forwards when only the remote moved, and stops without merging when both did", async () => {
    const { fx, git } = await boot();
    const other = join(fx.dir, "other");
    execFileSync("git", ["clone", "-q", fx.remote, other]);
    const commitElsewhere = (name: string) => {
      writeFileSync(join(other, name), "x\n");
      execFileSync("git", ["-C", other, "add", "-A"]);
      execFileSync("git", ["-C", other, "-c", "user.name=E", "-c", "user.email=e@x.test", "commit", "-q", "-m", name]);
      execFileSync("git", ["-C", other, "push", "-q", "origin", "main"]);
    };
    commitElsewhere("from-laptop.md");
    expect(await git.syncNow()).toMatchObject({ committed: 0, status: { diverged: false } });
    expect(fx.git("rev-parse", "HEAD").trim()).toBe(fx.remoteGit("rev-parse", "main").trim());

    commitElsewhere("again-from-laptop.md");
    appendFileSync(join(fx.vault, "Random notes.md"), "local\n");
    const remoteHead = fx.remoteGit("rev-parse", "main").trim();
    const r = await git.syncNow();
    expect(r).toMatchObject({ committed: 1, pushed: false, status: { diverged: true } });
    expect(fx.remoteGit("rev-parse", "main").trim()).toBe(remoteHead); // never forced
    expect(fx.git("log", "-1", "--format=%s").trim()).toBe("owner: sync from HomeBase (1 file)"); // never merged
  });
});
