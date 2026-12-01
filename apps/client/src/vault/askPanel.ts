import { create } from "zustand";
import { newId, type Agent, type Thread } from "@homebase/protocol";
import { mutate, showToast, syncStore } from "../sync/session";
import { aboutNoteText, askThreadTitle, pickAskThread, type AskLocal } from "./ask";
import { todayIn } from "./pure";

/**
 * The Notes tab's Ask panel: open or closed, the session it shows (rules in ask.ts), and whether a question
 * goes with the open note. Kept for as long as the app is open, so moving between notes keeps the panel.
 */
interface AskPanelState extends AskLocal {
  open: boolean;
  /** "Ask about this note": the open note's path goes with the question. */
  about: boolean;
}

export const useAskPanel = create<AskPanelState>(() => ({ open: false, threadId: null, fresh: false, about: true }));

export function openAsk(opts: { about?: boolean } = {}) {
  useAskPanel.setState({ open: true, ...(opts.about !== undefined ? { about: opts.about } : {}) });
}
export const closeAsk = () => useAskPanel.setState({ open: false });
export const toggleAsk = () => useAskPanel.setState((s) => ({ open: !s.open }));
export const setAskAbout = (about: boolean) => useAskPanel.setState({ about });
/** The current conversation stays in Sessions; the next question starts a new one. */
export const newAskConversation = () => useAskPanel.setState({ threadId: null, fresh: true });

/** The session the panel shows for this agent right now (null: none yet). */
export function currentAskThread(agentId: string | undefined, threads: Record<string, Thread>, local: AskLocal): string | null {
  return pickAskThread(Object.values(threads), agentId, local);
}

/**
 * Sends a question to the Notes agent in the panel's session, starting one if there is none. `notePath`: the
 * note it is about. Works offline (queued, like every message). Returns the session id.
 */
export function sendAsk(agent: Agent | undefined, text: string, source: "text" | "voice", notePath?: string | null, now?: boolean): string | null {
  const clean = text.trim();
  if (!clean) return null;
  if (!agent) {
    showToast("No Notes agent yet", "Start the connector on the machine that holds your vault.", "error");
    return null;
  }
  const local = useAskPanel.getState();
  let threadId = currentAskThread(agent.id, syncStore.getState().entities.threads, local);
  if (!threadId) {
    threadId = newId("thr");
    void mutate("thread.create", { threadId, title: askThreadTitle(todayIn(agent.vault?.tz, Date.now()).label), agentId: agent.id });
  }
  useAskPanel.setState({ threadId, fresh: false });
  void mutate("message.send", { threadId, messageId: newId("msg"), text: aboutNoteText(clean, notePath).slice(0, 20000), source, ...(now ? { delivery: "now" as const } : {}) });
  return threadId;
}
