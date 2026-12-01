import { describe, expect, it } from "vitest";
import { aboutNoteText, askLayout, askThreadTitle, isAskTitle, pickAskThread } from "../src/vault/ask";

const th = (id: string, title: string, createdAt: number, more: { agentId?: string | null; archived?: boolean } = {}) =>
  ({ id, title, createdAt, agentId: more.agentId === undefined ? "agt_notes" : more.agentId, archived: more.archived ?? false });

describe("Ask panel: which session it shows", () => {
  const threads = [
    th("thr_day", "Notes · Mon 30 Nov", 50), // the dictation session of the day: never the panel's
    th("thr_old", askThreadTitle("Fri 27 Nov"), 10),
    th("thr_new", askThreadTitle("Sun 29 Nov"), 40),
    th("thr_other", askThreadTitle("Sun 29 Nov"), 90, { agentId: "agt_dev" }),
    th("thr_gone", askThreadTitle("Mon 30 Nov"), 99, { archived: true }),
  ];

  it("reuses the newest Ask Notes session with the Notes agent that is not archived", () => {
    expect(pickAskThread(threads, "agt_notes")).toBe("thr_new");
  });

  it("starts none when there is no Ask session yet, or no Notes agent", () => {
    expect(pickAskThread([th("thr_day", "Notes · Mon 30 Nov", 50)], "agt_notes")).toBeNull();
    expect(pickAskThread(threads, undefined)).toBeNull();
  });

  it("keeps the session it showed last, even renamed, while it is still the Notes agent's and not archived", () => {
    const renamed = [...threads, th("thr_kept", "Pricing questions", 5)];
    expect(pickAskThread(renamed, "agt_notes", { threadId: "thr_kept", fresh: false })).toBe("thr_kept");
    expect(pickAskThread(threads, "agt_notes", { threadId: "thr_gone", fresh: false })).toBe("thr_new");
    expect(pickAskThread(threads, "agt_notes", { threadId: "thr_other", fresh: false })).toBe("thr_new");
    expect(pickAskThread(threads, "agt_notes", { threadId: "thr_missing", fresh: false })).toBe("thr_new");
  });

  it("shows nothing after New conversation, so the next question starts one", () => {
    expect(pickAskThread(threads, "agt_notes", { threadId: null, fresh: true })).toBeNull();
  });

  it("knows its own titles", () => {
    expect(askThreadTitle("Mon 30 Nov")).toBe("Ask Notes · Mon 30 Nov");
    expect(isAskTitle("Ask Notes · Mon 30 Nov")).toBe(true);
    expect(isAskTitle("Ask Notes")).toBe(true);
    expect(isAskTitle("Notes · Mon 30 Nov")).toBe(false);
    expect(isAskTitle("Ask Notesy")).toBe(false);
  });
});

describe("Ask panel: ask about this note", () => {
  it("adds the open note's path on its own line", () => {
    expect(aboutNoteText("  what did we quote?  ", "Clients/Example Co/2026/November.md")).toBe("what did we quote?\n\nAbout the note I have open: Clients/Example Co/2026/November.md");
  });

  it("sends the question alone when no note is open", () => {
    expect(aboutNoteText("what is due this week?", null)).toBe("what is due this week?");
    expect(aboutNoteText("what is due this week?", "  ")).toBe("what is due this week?");
  });
});

describe("Ask panel: sharing a wide window", () => {
  it("keeps list, note and panel side by side when they fit", () => {
    expect(askLayout(1400, true)).toEqual({ panelWidth: 420, showList: true, showNote: true });
  });

  it("keeps the note beside the panel when they do not all fit, and the list on the Notes home", () => {
    expect(askLayout(864, true)).toEqual({ panelWidth: 320, showList: false, showNote: true });
    expect(askLayout(864, false)).toEqual({ panelWidth: 320, showList: true, showNote: false });
  });

  it("sizes the panel at about a third, between 320 and 420 px", () => {
    expect(askLayout(1000, true).panelWidth).toBe(360);
    expect(askLayout(600, true).panelWidth).toBe(320);
    expect(askLayout(3000, true).panelWidth).toBe(420);
  });
});
