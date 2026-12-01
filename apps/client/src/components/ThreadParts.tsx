import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { isLiveRun, type Approval, type Message } from "@homebase/protocol";
import { liveImageWork } from "../images";
import { clock } from "../format";
import { useMap, useNow, useRunStream, useSync } from "../sync/hooks";
import { color, radius, space, tint } from "../theme";
import { MessagePictures } from "./Attachments";
import { GmailDraftCard } from "./GmailCards";
import { GeneratedImageCardView, ImageIssueCardView, MakerMark } from "./ImageCards";
import { SessionMarker } from "./ModelPicker";
import { AnswerMarkdown, Marked, type OnNoteLink } from "./NoteMarkdown";
import { Icon, T } from "./ui";
import { VaultCaptureCard } from "./VaultCards";

/**
 * The pieces of a session as the chat screen draws it (app/chats/[id].tsx), shared with the Notes tab's Ask
 * panel: the items in order (messages, approvals, the streamed reply, the "working" line) and their bubbles.
 */

export type ThreadItem =
  | { kind: "message"; key: string; at: number; message: Message }
  | { kind: "approval"; key: string; at: number; approval: Approval }
  | { kind: "stream"; key: string; at: number; text: string }
  | { kind: "working"; key: string; at: number };

/** A session's runs, its live run and what it is streaming, and everything to draw, oldest first. */
export function useThreadItems(id: string | null | undefined) {
  const messages = useMap("messages");
  const approvals = useMap("approvals");
  const runs = useMap("runs");
  const now = useNow();

  const threadRuns = useMemo(() => (id ? Object.values(runs).filter((r) => r.threadId === id).sort((a, b) => a.createdAt - b.createdAt) : []), [runs, id]);
  const liveRun = threadRuns.filter((r) => isLiveRun(r.status)).at(-1);
  const lastRun = threadRuns.at(-1);
  const stream = useRunStream(liveRun?.id, !!liveRun);
  // While OpenAI is making an image, the "working" line says so instead of naming the agent.
  const imageWork = liveImageWork(useSync((s) => (liveRun ? s.runEvents[liveRun.id] : undefined)));

  const items = useMemo<ThreadItem[]>(() => {
    if (!id) return [];
    const runIds = new Set(threadRuns.map((r) => r.id));
    const out: ThreadItem[] = [];
    for (const m of Object.values(messages)) if (m.threadId === id) out.push({ kind: "message", key: m.id, at: m.createdAt, message: m });
    for (const a of Object.values(approvals)) if (runIds.has(a.runId)) out.push({ kind: "approval", key: a.id, at: a.requestedAt, approval: a });
    out.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
    if (liveRun) {
      if (stream) out.push({ kind: "stream", key: "stream", at: now, text: stream });
      else if (liveRun.status !== "waiting_approval") out.push({ kind: "working", key: "working", at: now });
    }
    return out;
  }, [messages, approvals, threadRuns, id, liveRun, stream, now]);

  return { approvals, threadRuns, liveRun, lastRun, stream, imageWork, items, now };
}

/** `onLink`: what a tapped wikilink does. Left out, it opens the note in the Notes tab. */
/** `query`: the Find words, marked in the text (agent replies too); `current`: this is the match Find is on. */
export function Bubble({ m, pending, query, current, onLink }: { m: Message; pending: boolean; query?: string; current?: boolean; onLink?: OnNoteLink }) {
  const find = query ? { query, current } : null;
  // Where the model, the effort or the agent session changed: a quiet line, not an error.
  if (m.card?.type === "session_marker") return <SessionMarker card={m.card} text={m.text} />;
  if (m.role === "system") {
    return <View style={st.system}><Icon name="alert-triangle" size={13} tone={color.danger} /><T v="small" tone={color.danger} style={{ flexShrink: 1 }}>{m.text}</T></View>;
  }
  if (m.card?.type === "vault_capture") return <View style={st.inlineApproval}><VaultCaptureCard card={m.card} /></View>;
  // An image made in the session, by OpenAI or by Claude: its own card, with the maker at the top.
  if (m.card?.type === "generated_image") return <View style={st.inlineApproval}><GeneratedImageCardView card={m.card} threadId={m.threadId} /></View>;
  if (m.card?.type === "image_issue") return <View style={st.inlineApproval}><ImageIssueCardView card={m.card} /></View>;
  if (m.card) return <View style={st.inlineApproval}><GmailDraftCard card={m.card} /></View>;
  const mine = m.role === "user";
  return (
    <View style={[st.bubbleRow, mine && { justifyContent: "flex-end" }]}>
      <View style={[st.bubble, mine ? st.mine : st.theirs, pending && { opacity: 0.6 }]}>
        {/* Pictures the owner attached: thumbnails, tap for full size. Same on every device (bytes from the hub, by id). */}
        {m.attachments?.length ? <MessagePictures items={m.attachments} /> : null}
        {/* Agent replies are markdown: headings, bold, lists, code and tables render; wikilinks become chips that open the note. */}
        {!mine ? <AnswerMarkdown text={m.text} onLink={onLink} find={find} /> : m.text.trim() ? <T selectable style={{ lineHeight: 22 }}><Marked text={m.text} find={find} /></T> : null}
        <View style={st.meta}>
          {m.source === "voice" ? <Icon name="mic" size={11} tone={color.textMuted} /> : null}
          <T v="small" muted style={{ fontSize: 11 }}>{pending ? "queued" : clock(m.createdAt)}</T>
        </View>
      </View>
    </View>
  );
}

/** The reply as it streams in. */
export function StreamBubble({ text, onLink }: { text: string; onLink?: OnNoteLink }) {
  return (
    <View style={st.bubbleRow}>
      <View style={[st.bubble, st.theirs, { borderColor: tint(color.accent, 0.5) }]}>
        <AnswerMarkdown text={text} streaming onLink={onLink} />
        <T tone={color.accent} style={{ lineHeight: 18 }}>▍</T>
      </View>
    </View>
  );
}

/** "Agent is working…", or what the image maker is doing. */
export function WorkingLine({ name, imageWork }: { name?: string; imageWork: ReturnType<typeof liveImageWork> }) {
  if (imageWork) return <View style={st.working} testID="image-working"><MakerMark maker={imageWork.maker} small /><T v="small" tone={color.accent}>{imageWork.text}…</T></View>;
  return <View style={st.working}><View style={st.dot} /><T v="small" tone={color.accent}>{name ?? "Agent"} is working…</T></View>;
}

const st = StyleSheet.create({
  bubbleRow: { flexDirection: "row" },
  bubble: { maxWidth: "86%", borderRadius: radius.lg, paddingHorizontal: space.lg, paddingVertical: space.md, borderWidth: 1, gap: 4 },
  mine: { backgroundColor: tint(color.accent, 0.13), borderColor: tint(color.accent, 0.28), borderBottomRightRadius: 6 },
  theirs: { backgroundColor: color.surface, borderColor: color.border, borderBottomLeftRadius: 6 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-end" },
  system: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "center", paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: tint(color.danger, 0.1), maxWidth: "92%" },
  inlineApproval: { marginVertical: space.xs, maxWidth: 560, width: "100%" },
  working: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.accent },
});
