import { router, usePathname } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isUnread } from "@homebase/protocol";
import { RAIL_WIDTH, Split, useLayout } from "../layout/Shell";
import { usePresence } from "../notifications/presence";
import { useMap, useSync } from "../sync/hooks";
import { mutate } from "../sync/session";
import { color, radius, space } from "../theme";
import { NOTES_LIST_WIDTH, askLayout } from "../vault/ask";
import { closeAsk, currentAskThread, newAskConversation, sendAsk, setAskAbout, useAskPanel } from "../vault/askPanel";
import { fileName, openLink, useNotesAgent } from "../vault/vault";
import { ApprovalCard } from "./ApprovalCard";
import { RunStatusChip } from "./bits";
import { Composer } from "./Composer";
import type { OnNoteLink } from "./NoteMarkdown";
import { Bubble, StreamBubble, WorkingLine, useThreadItems, type ThreadItem } from "./ThreadParts";
import { Btn, Empty, Icon, IconBtn, T } from "./ui";

/**
 * The Notes tab's Ask panel (issue: chat with the Notes agent inside the Notes tab). A conversation with the
 * Notes agent beside the vault: a panel on the right of a wide window, a sheet from the bottom on a phone.
 * Under the hood it is an ordinary session (which one: vault/ask.ts), so it is in Sessions too and resumes.
 * Citations open the note here; the agent's approvals (an append in Manual mode) show inline. It adds no
 * powers: the Notes agent can still only read the vault and append to the daily notes.
 */

// Replies marked read from the panel, so the panel on a screen underneath does not ask a second time.
const readSent: Record<string, number> = {};

export function AskPanel({ notePath, sheet }: { notePath?: string; sheet?: boolean }) {
  const agent = useNotesAgent();
  const threads = useMap("threads");
  const localId = useAskPanel((s) => s.threadId);
  const fresh = useAskPanel((s) => s.fresh);
  const about = useAskPanel((s) => s.about);
  const threadId = useMemo(() => currentAskThread(agent?.id, threads, { threadId: localId, fresh }), [agent?.id, threads, localId, fresh]);
  const thread = threadId ? threads[threadId] : undefined;
  const { approvals, liveRun, stream, imageWork, items, now } = useThreadItems(threadId);
  const serverMessages = useSync((s) => s.server.messages);
  const list = useRef<FlatList<ThreadItem>>(null);

  // On screen in the Notes tab with the app in front: the agent's reply is read, as it would be in Sessions.
  const focused = usePresence((p) => p.focused && /^\/notes(\/|$)/.test(p.path));
  useEffect(() => {
    if (!focused || !thread || thread.lastAgentAt == null || !isUnread(thread)) return;
    if ((readSent[thread.id] ?? 0) >= thread.lastAgentAt) return;
    readSent[thread.id] = thread.lastAgentAt;
    void mutate("thread.read", { threadId: thread.id, at: thread.lastAgentAt });
  }, [focused, thread]);

  // Keep the newest item in view unless the owner scrolled up to read.
  const pinned = useRef(true);
  const toEnd = useCallback(() => {
    if (pinned.current) list.current?.scrollToEnd({ animated: false });
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    pinned.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 80;
  }, []);
  const pending = Object.values(approvals).filter((a) => a.status === "pending").length;
  useEffect(() => {
    const t = setTimeout(toEnd, 60);
    return () => clearTimeout(t);
  }, [items.length, stream.length, pending, threadId, toEnd]);

  // A citation opens the note in the Notes tab. On a phone the sheet steps aside so the note is in view;
  // the conversation is still there when Ask is opened again.
  const onLink: OnNoteLink = useCallback((link, from) => {
    if (sheet) closeAsk();
    openLink(link, from);
  }, [sheet]);

  const send = (text: string, source: "text" | "voice", _pics?: unknown, now?: boolean) => {
    pinned.current = true;
    sendAsk(agent, text, source, about && notePath ? notePath : null, now);
  };
  const openInSessions = () => {
    if (!threadId) return;
    if (sheet) closeAsk();
    router.navigate(`/chats/${threadId}` as any);
  };

  const status = !agent ? "no Notes agent" : agent.status !== "online" ? "offline" : agent.statusNote ? "needs setup" : "online";
  const hint = agent && agent.status !== "online" ? "The Notes agent is offline. Your question is saved and is answered when its connector is back." : agent?.statusNote ?? undefined;
  const aboutChip = notePath ? (
    <Pressable onPress={() => setAskAbout(!about)} accessibilityRole="switch" accessibilityState={{ checked: about }} testID="ask-about-note"
      accessibilityLabel={about ? `Asking about ${fileName(notePath)}. Tap to ask about all notes` : `Ask about ${fileName(notePath)}`}
      style={({ hovered }: any) => [st.chip, about && st.chipOn, hovered && { borderColor: color.borderStrong }]}>
      <Icon name={about ? "check" : "file-text"} size={13} tone={about ? color.text : color.textMuted} />
      <T v="small" numberOfLines={1} tone={about ? color.text : color.textDim} style={{ flexShrink: 1 }}>{about ? `About ${fileName(notePath)}` : "Ask about this note"}</T>
    </Pressable>
  ) : undefined;

  return (
    <View style={st.panel} testID="ask-panel">
      <View style={st.head}>
        <Icon name="message-circle" size={16} tone={color.textDim} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T v="heading" numberOfLines={1} accessibilityRole="header">Ask your notes</T>
          <T v="small" muted numberOfLines={1}>{`${thread?.title ?? "New conversation"} · ${status}`}</T>
        </View>
        {thread ? <IconBtn icon="plus" label="New conversation" size={18} onPress={newAskConversation} testID="ask-new" /> : null}
        {thread ? <IconBtn icon="external-link" label="Open in Sessions" size={18} onPress={openInSessions} testID="ask-open-session" /> : null}
        <IconBtn icon="x" label="Close Ask" size={18} onPress={closeAsk} testID="ask-close" />
      </View>
      {liveRun ? (
        <View style={st.runBar}>
          <RunStatusChip status={liveRun.status} />
          <View style={{ flex: 1 }} />
          <Btn small kind="danger" icon="square" label="Cancel" onPress={() => void mutate("run.cancel", { runId: liveRun.id })} />
        </View>
      ) : null}
      <FlatList
        ref={list}
        data={items}
        keyExtractor={(i) => i.key}
        style={{ flex: 1 }}
        contentContainerStyle={st.listContent}
        onContentSizeChange={toEnd}
        onLayout={toEnd}
        onScroll={onScroll}
        scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          <Empty icon="book-open" title={agent ? "Ask about your notes" : "No Notes agent yet"}
            body={agent ? "Answers cite the notes they came from; tap one to open it here. This conversation is a session with the Notes agent, so it is in Sessions too." : "Start the connector on the machine that holds your vault."} />
        }
        renderItem={({ item }) => {
          if (item.kind === "message") return <Bubble m={item.message} pending={!serverMessages[item.message.id]} onLink={onLink} />;
          if (item.kind === "approval") return <View style={st.inline}><ApprovalCard approval={item.approval} now={now} /></View>;
          if (item.kind === "stream") return <StreamBubble text={item.text} onLink={onLink} />;
          return <WorkingLine name={agent?.name} imageWork={imageWork} />;
        }}
      />
      <Composer onSend={send} working={!!liveRun} placeholder={notePath && about ? "Ask about this note" : "Ask the Notes agent"} hint={hint} accessory={aboutChip} disabled={!agent} />
    </View>
  );
}

/** The phone's Ask: the same panel in a sheet from the bottom, over the note. */
function AskSheet({ notePath, here }: { notePath?: string; here: boolean }) {
  const open = useAskPanel((s) => s.open) && here;
  const insets = useSafeAreaInsets();
  const { height } = useLayout();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={closeAsk} statusBarTranslucent>
      <KeyboardAvoidingView style={st.scrim} behavior={Platform.OS === "web" ? undefined : "padding"}>
        <Pressable style={{ flex: 1, minHeight: insets.top + 48 }} onPress={closeAsk} accessibilityLabel="Close Ask" />
        <View style={[st.sheet, { height: Math.max(360, Math.round(height * 0.82) - insets.top) }]}>
          <View style={st.grabber} />
          <AskPanel notePath={notePath} sheet />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * The Notes tab's frame: the vault (list and note, as `Split` lays them out) and the Ask panel. Closed, it is
 * exactly `Split`. Open on a wide window, the panel sits on the right and the vault keeps the rest (askLayout);
 * on a phone it is a sheet.
 */
export function NotesFrame({ list, detail, show, notePath }: { list: React.ReactNode; detail: React.ReactNode; show: "list" | "detail"; notePath?: string }) {
  const { wide, width } = useLayout();
  const open = useAskPanel((s) => s.open);
  // The Notes home stays mounted under an open note: only the screen in front shows the sheet.
  const path = usePathname();
  if (!wide) {
    return (
      <>
        <Split show={show} list={list} detail={detail} />
        <AskSheet notePath={notePath} here={show === "detail" ? path.startsWith("/notes/view") : path === "/notes"} />
      </>
    );
  }
  if (!open) return <Split show={show} list={list} detail={detail} />;
  const l = askLayout(width - RAIL_WIDTH, show === "detail");
  return (
    <View style={st.frame}>
      {l.showList ? <View style={l.showNote ? st.master : { flex: 1, minWidth: 0 }}>{list}</View> : null}
      {l.showNote ? <View style={{ flex: 1, minWidth: 0 }}>{detail}</View> : null}
      <View style={[st.side, { width: l.panelWidth }]}><AskPanel notePath={notePath} /></View>
    </View>
  );
}

const st = StyleSheet.create({
  frame: { flex: 1, flexDirection: "row", backgroundColor: color.bg },
  master: { width: NOTES_LIST_WIDTH, borderRightWidth: 1, borderRightColor: color.border },
  side: { borderLeftWidth: 1, borderLeftColor: color.border },
  panel: { flex: 1, minHeight: 0, backgroundColor: color.bg },
  head: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingLeft: space.lg, paddingRight: space.sm, minHeight: 60, borderBottomWidth: 1, borderBottomColor: color.border },
  runBar: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.border },
  listContent: { padding: space.md, gap: space.sm, flexGrow: 1 },
  inline: { marginVertical: space.xs, width: "100%" },
  chip: {
    flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", height: 30, paddingHorizontal: space.md, borderRadius: radius.pill,
    borderWidth: 1, borderColor: color.border,
  },
  chipOn: { backgroundColor: color.surface3, borderColor: color.borderStrong },
  scrim: { flex: 1, backgroundColor: color.overlay, justifyContent: "flex-end" },
  sheet: {
    backgroundColor: color.bg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, borderWidth: 1, borderBottomWidth: 0, borderColor: color.borderStrong,
    overflow: "hidden", paddingTop: space.sm, width: "100%", maxWidth: 720, alignSelf: "center",
  },
  grabber: { width: 40, height: 4, borderRadius: 2, backgroundColor: color.borderStrong, alignSelf: "center" },
});
