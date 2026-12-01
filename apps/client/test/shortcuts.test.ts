import { describe, expect, it } from "vitest";
import { ShortcutRegistry, keysLabel, matchShortcut, stepThrough } from "../src/shortcuts";
import { findMatches, markParts, stepMatch } from "../src/sessionFind";

describe("keyboard shortcuts", () => {
  it("maps Ctrl and Cmd chords", () => {
    expect(matchShortcut({ key: "n", ctrlKey: true })).toBe("new");
    expect(matchShortcut({ key: "N", metaKey: true })).toBe("new");
    expect(matchShortcut({ key: "f", ctrlKey: true })).toBe("find");
    expect(matchShortcut({ key: "F", ctrlKey: true, shiftKey: true })).toBe("searchAll");
    expect(matchShortcut({ key: "k", ctrlKey: true })).toBe("searchAll");
    expect(matchShortcut({ key: "/", ctrlKey: true })).toBe("help");
    expect(matchShortcut({ key: ",", ctrlKey: true })).toBe("settings");
    expect(matchShortcut({ key: "3", ctrlKey: true })).toBe("tab3");
    expect(matchShortcut({ key: "ArrowUp", altKey: true })).toBe("prevSession");
    expect(matchShortcut({ key: "ArrowDown", altKey: true })).toBe("nextSession");
  });

  it("leaves ordinary typing, Ctrl+D and other chords alone", () => {
    expect(matchShortcut({ key: "n" })).toBeNull();
    expect(matchShortcut({ key: "f", shiftKey: true })).toBeNull();
    expect(matchShortcut({ key: "d", ctrlKey: true })).toBeNull(); // dictation has its own handler
    expect(matchShortcut({ key: "c", ctrlKey: true })).toBeNull();
    expect(matchShortcut({ key: "n", ctrlKey: true, altKey: true })).toBeNull();
    expect(matchShortcut({ key: "7", ctrlKey: true })).toBeNull();
    expect(matchShortcut({ key: "ArrowUp" })).toBeNull();
  });

  it("gives a shortcut to the highest priority, then to the screen opened last", () => {
    const r = new ShortcutRegistry();
    const calls: string[] = [];
    const offList = r.add("find", () => calls.push("list"));
    const offThread = r.add("find", () => calls.push("thread"), 10);
    r.add("find", () => calls.push("later list"));
    r.handlerFor("find")!();
    offThread();
    r.handlerFor("find")!();
    offList();
    expect(calls).toEqual(["thread", "later list"]);
    expect(r.handlerFor("new")).toBeNull();
  });

  it("steps through a list without running off either end", () => {
    expect(stepThrough(["a", "b", "c"], "b", 1)).toBe("c");
    expect(stepThrough(["a", "b", "c"], "c", 1)).toBeNull();
    expect(stepThrough(["a", "b", "c"], "a", -1)).toBeNull();
    expect(stepThrough(["a", "b", "c"], undefined, 1)).toBe("a");
    expect(stepThrough(["a", "b", "c"], "gone", -1)).toBe("c");
    expect(stepThrough([], "a", 1)).toBeNull();
  });

  it("labels keys for Windows and Mac", () => {
    expect(keysLabel("Mod+N", false)).toBe("Ctrl+N");
    expect(keysLabel("Mod+Shift+F  or  Mod+K", true)).toBe("Cmd+Shift+F  or  Cmd+K");
  });
});

describe("find in a session", () => {
  const items = [
    { key: "m1", text: "Deploy the staging fix" },
    { key: "m2", text: "The staging deploy is done." },
    { key: "m3", text: "Nothing to see here" },
  ];

  it("matches every word, in any order and any case", () => {
    expect(findMatches(items, "staging")).toEqual(["m1", "m2"]);
    expect(findMatches(items, "DEPLOY   staging")).toEqual(["m1", "m2"]);
    expect(findMatches(items, "deploy done")).toEqual(["m2"]);
    expect(findMatches(items, "missing")).toEqual([]);
    expect(findMatches(items, "   ")).toEqual([]);
  });

  it("starts at the newest match and wraps both ways", () => {
    expect(stepMatch(3, -1, "older")).toBe(2);
    expect(stepMatch(3, 2, "older")).toBe(1);
    expect(stepMatch(3, 0, "older")).toBe(2);
    expect(stepMatch(3, 2, "newer")).toBe(0);
    expect(stepMatch(0, 0, "older")).toBe(-1);
  });

  it("marks the matching words", () => {
    expect(markParts("Deploy the staging fix", "staging deploy")).toEqual([
      { text: "Deploy", hit: true }, { text: " the ", hit: false }, { text: "staging", hit: true }, { text: " fix", hit: false },
    ]);
    expect(markParts("a (b) c", "(b)")).toEqual([{ text: "a ", hit: false }, { text: "(b)", hit: true }, { text: " c", hit: false }]);
    expect(markParts("plain", "")).toEqual([{ text: "plain", hit: false }]);
  });
});
