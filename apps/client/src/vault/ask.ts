import type { Thread } from "@homebase/protocol";

/**
 * The Notes tab's Ask panel, the pure parts: which session the panel shows, the words sent with
 * "ask about this note", and how the panel shares a wide window with the vault. Unit-tested.
 *
 * The panel's conversation is an ordinary session with the Notes agent, so it is listed in Sessions and
 * can be opened there. The panel starts its sessions with a title that begins "Ask Notes", and shows:
 *   1. the session it showed last since the app was opened, while that session is still with the Notes agent
 *      and not archived (so a session renamed in Sessions meanwhile stays in the panel);
 *   2. otherwise the newest session with the Notes agent whose title begins "Ask Notes" and that is not archived;
 *   3. otherwise nothing yet: the first question starts one.
 * "New conversation" leaves the current one in Sessions and starts afresh with the next question.
 * Dictations ("Add to today") keep their own daily session ("Notes · <day>") and never show here.
 */

export const ASK_TITLE = "Ask Notes";

/** The title of a session the panel starts, e.g. "Ask Notes · Mon 30 Nov". */
export const askThreadTitle = (dayLabel: string) => `${ASK_TITLE} · ${dayLabel}`;

export const isAskTitle = (title: string) => title === ASK_TITLE || title.startsWith(`${ASK_TITLE} · `);

/** What this device remembers: the session the panel showed last, or that the owner asked for a new one. */
export interface AskLocal {
  threadId: string | null;
  fresh: boolean;
}

type ThreadLike = Pick<Thread, "id" | "title" | "agentId" | "archived" | "createdAt">;

/** The session the panel shows, or null when the next question starts a new one. */
export function pickAskThread(threads: ThreadLike[], agentId: string | null | undefined, local: AskLocal = { threadId: null, fresh: false }): string | null {
  if (!agentId || local.fresh) return null;
  const usable = (t: ThreadLike | undefined) => !!t && t.agentId === agentId && !t.archived;
  if (local.threadId) {
    const kept = threads.find((t) => t.id === local.threadId);
    if (usable(kept)) return kept!.id;
  }
  const newest = threads.filter((t) => usable(t) && isAskTitle(t.title)).sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))[0];
  return newest?.id ?? null;
}

/**
 * "Ask about this note": the question, then the open note's vault path on a line of its own, so the agent
 * reads that note first. No note: the question as it is.
 */
export function aboutNoteText(question: string, notePath: string | null | undefined): string {
  const q = question.trim();
  const path = notePath?.trim();
  if (!path) return q;
  return `${q}\n\nAbout the note I have open: ${path}`;
}

/** Widths of the Notes tab beside the panel on a wide window (the rail is not included). */
export const NOTES_LIST_WIDTH = 400;
const MIN_NOTE_WIDTH = 420;

/**
 * How a wide window is shared while the panel is open. The panel takes about a third (320 to 420 px). When the
 * list, the note and the panel do not all fit, the note stays beside the panel and the list steps aside; on the
 * Notes home, with no note open, the list stays.
 */
export function askLayout(contentWidth: number, noteOpen: boolean): { panelWidth: number; showList: boolean; showNote: boolean } {
  const panelWidth = Math.round(Math.min(420, Math.max(320, contentWidth * 0.36)));
  if (contentWidth >= NOTES_LIST_WIDTH + MIN_NOTE_WIDTH + panelWidth) return { panelWidth, showList: true, showNote: true };
  return noteOpen ? { panelWidth, showList: false, showNote: true } : { panelWidth, showList: true, showNote: false };
}
