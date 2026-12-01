import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { FILES_CAPABILITY, TERMINAL_CAPABILITY, newId, type MessageAttachment } from "@homebase/protocol";
import { attachState } from "../../src/attachments";
import { ApprovalCard } from "../../src/components/ApprovalCard";
import { RunStatusChip } from "../../src/components/bits";
import { Composer } from "../../src/components/Composer";
import { ImagesSwitch } from "../../src/components/ImageCards";
import { ModeSwitch, ModeTag } from "../../src/components/ModeSwitch";
import { ModelSwitch } from "../../src/components/ModelPicker";
import { FoldersSwitch } from "../../src/components/Folders";
import { Placeholder } from "../../src/components/lists";
import { LeftOffBar, SessionList, SessionSheet } from "../../src/components/sessions";
import { BrowserBar } from "../../src/components/BrowserPanel";
import { Btn, Empty, Icon, IconBtn, T } from "../../src/components/ui";
import { Header, Split, useLayout } from "../../src/layout/Shell";
import { MODE, agentModes, effectiveMode, modeWords } from "../../src/modes";
import { useOne, useSetting, useSync } from "../../src/sync/hooks";
import { mutate } from "../../src/sync/session";
import { color, radius, space, tint } from "../../src/theme";
import { startFolder } from "../../src/workspace/model";
import { WorkspacePane, type WorkspacePaneHandle } from "../../src/workspace/WorkspacePane";
import { speak, stopSpeaking } from "../../src/voice/tts";
import { findMatches, stepMatch } from "../../src/sessionFind";
import { isMac, useShortcut } from "../../src/useShortcuts";
import { SubagentPanel, SubagentSheet, SubagentStrip } from "../../src/components/Subagents";
import { Bubble, StreamBubble, WorkingLine, useThreadItems, type ThreadItem as Item } from "../../src/components/ThreadParts";

/** What the chat asks for: files or a terminal on an agent's machine, starting in a folder. */
type WorkspaceAsk = { agentId: string; path: string | null; terminal: boolean };

function Thread({ id, onWorkspace, onSubagent, openSubagent }: {
  id: string; onWorkspace: (ask: WorkspaceAsk) => void;
  /** Wide window: a sub-agent opens in a panel beside the chat. Otherwise in a sheet. */
  onSubagent?: (runId: string, subId: string) => void; openSubagent?: string | null;
}) {
  const [subSheet, setSubSheet] = useState<string | null>(null);
  const thread = useOne("threads", id);
  const agent = useSync((s) => (thread?.agentId ? s.entities.agents[thread.agentId] : undefined));
  const project = useSync((s) => (thread?.projectId ? s.entities.projects[thread.projectId] : undefined));
  const [organising, setOrganising] = useState(false);
  const serverMessages = useSync((s) => s.server.messages);
  const defaultReadBack = useSetting("voice.readBack", false);
  const [readBack, setReadBack] = useState<boolean | null>(null);
  const reading = readBack ?? defaultReadBack;
  const list = useRef<FlatList<Item>>(null);

  const { approvals, liveRun, lastRun, stream, imageWork, items, now } = useThreadItems(id);

  // Opening a session shows its latest message. The list draws long sessions in batches and the height keeps
  // growing as it measures them, so it stays pinned to the bottom until the owner scrolls up; scrolling back
  // down to the end pins it again. "Latest" jumps back from anywhere.
  // Only the owner's own scrolling (wheel, touch, keys, the scrollbar) unpins it: the list moving by itself while
  // it measures never does.
  const pinned = useRef(true);
  const userAt = useRef(0);
  const markUser = useCallback(() => { userAt.current = Date.now(); }, []);
  const [away, setAway] = useState(false);
  const toLatest = useCallback((animated = false) => {
    pinned.current = true;
    setAway(false);
    list.current?.scrollToEnd({ animated });
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    if (contentSize.height - (contentOffset.y + layoutMeasurement.height) < 80) {
      pinned.current = true;
      setAway(false);
    } else if (Date.now() - userAt.current < 700) {
      pinned.current = false;
      setAway(true);
    } else if (pinned.current) {
      list.current?.scrollToEnd({ animated: false });
    }
  }, []);
  // The list reports a new height before it has taken it in itself, so its own scrollToEnd lands short:
  // scroll to the height it reported, and once more on the next frame.
  const followEnd = useCallback((_w?: number, h?: number) => {
    if (!pinned.current) return;
    if (typeof h === "number") list.current?.scrollToOffset({ offset: h, animated: false });
    requestAnimationFrame(() => pinned.current && list.current?.scrollToEnd({ animated: false }));
  }, []);
  useEffect(() => {
    // Desktop: the owner's own scrolling on the list.
    if (Platform.OS !== "web") return;
    const node = (list.current as any)?.getScrollableNode?.() as HTMLElement | undefined;
    if (!node?.addEventListener) return;
    const kinds = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    kinds.forEach((k) => node.addEventListener(k, markUser, { passive: true }));
    return () => kinds.forEach((k) => node.removeEventListener(k, markUser));
  }, [markUser, !!thread]); // eslint-disable-line react-hooks/exhaustive-deps
  // While a long session opens, the list keeps drawing batches; keep it on the latest message until it settles.
  // Counted from when the messages are there: on a cold start they arrive after the screen does.
  const hasItems = items.length > 0;
  useEffect(() => {
    if (!hasItems) return;
    let n = 0;
    const t = setInterval(() => {
      if (pinned.current) list.current?.scrollToEnd({ animated: false });
      if (++n >= 25) clearInterval(t);
    }, 120);
    return () => clearInterval(t);
  }, [hasItems]);

  // Keep the newest item in view as messages, approvals and streamed text arrive, unless the owner is reading further up.
  const tailKey = `${items.length}:${items.at(-1)?.key}:${stream.length}:${Object.values(approvals).filter((a) => a.status === "pending").length}`;
  useEffect(() => {
    if (!pinned.current) return;
    const timers = [60, 250, 600].map((ms) => setTimeout(() => pinned.current && list.current?.scrollToEnd({ animated: ms > 60 }), ms));
    return () => timers.forEach(clearTimeout);
  }, [tailKey]);

  // Find in this session (Ctrl+F, or the search button). Enter: older match; Shift+Enter: newer; Esc closes.
  const [finding, setFinding] = useState(false);
  const [findText, setFindText] = useState("");
  const query = useDeferredValue(findText).trim();
  const findInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [hitKey, setHitKey] = useState<string | null>(null);
  const matches = useMemo(() => {
    if (!finding || !query) return [];
    return findMatches(items.flatMap((i) => (i.kind === "message" ? [{ key: i.key, text: i.message.text }]
      : i.kind === "approval" ? [{ key: i.key, text: `${i.approval.title} ${i.approval.summary ?? ""}` }] : [])), query);
  }, [items, query, finding]);
  const matchSet = useMemo(() => new Set(matches), [matches]);
  const hitAt = hitKey ? matches.indexOf(hitKey) : -1;
  // A new search starts at the newest match.
  useEffect(() => setHitKey(matches.at(-1) ?? null), [query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (hitKey === null && matches.length) setHitKey(matches.at(-1)!);
  }, [matches, hitKey]);
  const scrollToKey = useCallback((key: string) => {
    const index = items.findIndex((i) => i.key === key);
    if (index < 0) return;
    pinned.current = false;
    setAway(true);
    list.current?.scrollToIndex({ index, viewPosition: 0.3, animated: true });
  }, [items]);
  useEffect(() => {
    if (finding && hitKey) scrollToKey(hitKey);
  }, [hitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const stepFind = (dir: "older" | "newer") => {
    const next = stepMatch(matches.length, hitAt, dir);
    if (next < 0) return;
    if (matches[next] === hitKey) scrollToKey(hitKey);
    else setHitKey(matches[next]);
  };
  const openFind = useCallback(() => {
    // Keys typed before the find box takes focus must not land in the message box.
    if (Platform.OS === "web" && typeof document !== "undefined") (document.activeElement as HTMLElement | null)?.blur?.();
    setFinding(true);
    setTimeout(() => {
      findInput.current?.focus();
      (findInput.current as any)?.select?.();
    }, 30);
  }, []);
  const closeFind = () => {
    setFinding(false);
    setFindText("");
    setHitKey(null);
  };
  useShortcut("find", openFind, { priority: 10 });

  // Read-back of new assistant messages. (Marking the session read is done once for the whole app, in notifications/Attention.tsx.)
  const lastSpoken = useRef<string | null>(null);
  const primed = useRef(false);
  useEffect(() => {
    const msgs = items.filter((i): i is Extract<Item, { kind: "message" }> => i.kind === "message");
    const lastAssistant = [...msgs].reverse().find((i) => i.message.role === "assistant");
    if (!primed.current) {
      primed.current = true; // never read history aloud when the screen opens
      lastSpoken.current = lastAssistant?.key ?? null;
      return;
    }
    if (reading && lastAssistant && lastAssistant.key !== lastSpoken.current) speak(lastAssistant.message.text);
    lastSpoken.current = lastAssistant?.key ?? null;
  }, [items, id, reading]);
  useEffect(() => () => stopSpeaking(), []);

  if (!thread) return <Placeholder icon="message-square" title="Session not found" />;

  const send = (text: string, source: "text" | "voice", attachments?: MessageAttachment[], now?: boolean) => {
    // What you just sent, and the reply to it, come into view even if you were reading further up.
    toLatest(true);
    // While the agent works the message goes into its run: at its next step, or at once with "Interrupt and send now".
    void mutate("message.send", { threadId: id, messageId: newId("msg"), text, source, ...(attachments?.length ? { attachments } : {}), ...(now ? { delivery: "now" as const } : {}) });
  };
  // Pictures: any agent that says it can look at them, and a thread with no agent (the owner's own notes).
  const pictures = attachState(agent, !!thread.agentId);
  // The mode the next run starts in. A live run shows the mode it is actually in.
  const modes = agentModes(agent);
  const mode = effectiveMode(agent, thread);
  const shownRun = liveRun ?? lastRun;
  // Files, the editor and the terminal on the agent's machine, starting in the folder this session works in.
  const hostFiles = !!agent?.capabilities?.includes(FILES_CAPABILITY);
  const hostTerminal = !!agent?.capabilities?.includes(TERMINAL_CAPABILITY);
  const workFolder = agent ? startFolder({ threadCwd: thread.cwd, lastRunCwd: lastRun?.cwd, projectCwd: project?.defaultCwd, agentDefault: agent.defaultCwd, workspaces: agent.workspaces }) : null;
  const openWorkspace = (term: boolean) => onWorkspace({ agentId: agent!.id, path: workFolder, terminal: term });
  const composerHint = agent && agent.status !== "online" ? `${agent.name} is offline. Your message is saved and the run starts when its connector is back.`
    : agent?.statusNote ?? (mode ? modeWords(mode, agent).short : undefined);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.bg }} behavior={Platform.OS === "web" ? undefined : "padding"}>
      <View style={st.head}>
        <Header
          title={thread.title}
          subtitle={`${project?.name ?? "Unsorted"} · ${agent ? `${agent.name} · ${agent.status !== "online" ? "offline" : agent.statusNote ? "needs setup" : "online"}` : "no agent"}`}
          back="/chats"
          right={
            <>
              <IconBtn icon="search" label={`Find in this session (${isMac ? "Cmd" : "Ctrl"}+F)`} active={finding} testID="find-in-session"
                onPress={() => (finding ? closeFind() : openFind())} />
              {hostFiles ?<IconBtn icon="code" label={`Files and editor on ${agent!.name}'s machine${workFolder ? `, in ${workFolder}` : ""}`} testID="open-files" onPress={() => openWorkspace(false)} /> : null}
              {hostTerminal ? <IconBtn icon="terminal" label="Terminal on the agent's machine" testID="open-terminal" onPress={() => openWorkspace(true)} /> : null}
              {/* One button for everything that organises the session: project, name, note, pin, archive. */}
              <IconBtn icon="folder" label={project ? `In ${project.name}. File, rename, pin or add a note` : "Unsorted. File, rename, pin or add a note"} active={!!project}
                onPress={() => setOrganising(true)} />
              <IconBtn icon={reading ? "volume-2" : "volume-x"} label={reading ? "Read-back on" : "Read-back off"} active={reading}
                onPress={() => { if (reading) stopSpeaking(); setReadBack(!reading); }} />
            </>
          }
        />
        {lastRun && (liveRun || lastRun.status === "failed" || lastRun.status === "offline") ? (
          <View style={st.runBar}>
            <RunStatusChip status={(liveRun ?? lastRun).status} />
            {liveRun && shownRun?.mode ? <ModeTag mode={shownRun.mode} /> : null}
            <T v="small" style={{ flex: 1 }} numberOfLines={1} onPress={() => router.navigate(`/runs/${(liveRun ?? lastRun).id}` as any)}>
              {liveRun ? "View the run timeline" : lastRun.error ?? "Open the run"}
            </T>
            {liveRun ? <Btn small kind="danger" icon="square" label="Cancel" onPress={() => void mutate("run.cancel", { runId: liveRun.id })} />
              : <Btn small kind="ghost" icon="list" label="Run" onPress={() => router.navigate(`/runs/${lastRun.id}` as any)} />}
          </View>
        ) : null}
        <LeftOffBar thread={thread} agent={agent} live={!!liveRun} now={now} onEdit={() => setOrganising(true)} />
        {/* The agent's browser, live: only for an agent whose connector runs one. Opens to the picture and the take-over buttons. */}
        <BrowserBar agent={agent} liveRun={liveRun} threadId={id} />
        {/* Sub-agents the agent started in this session's latest run: how many, what each is doing, its own timeline on a tap. */}
        {shownRun ? (
          <SubagentStrip run={shownRun} openId={onSubagent ? openSubagent : subSheet}
            onOpen={(subId) => (onSubagent ? onSubagent(shownRun.id, subId) : setSubSheet(subId))} />
        ) : null}
        {finding ? (
          <View style={st.findBar} testID="find-bar">
            <Icon name="search" size={15} tone={color.textMuted} />
            <TextInput ref={findInput} value={findText} onChangeText={setFindText} placeholder="Find in this session" placeholderTextColor={color.textMuted}
              style={st.findInput} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Find in this session" testID="find-input"
              blurOnSubmit={false} returnKeyType="search"
              onSubmitEditing={() => { if (Platform.OS !== "web") stepFind("older"); }}
              onKeyPress={(e: any) => {
                const k = e.nativeEvent?.key;
                if (k === "Enter") { e.preventDefault?.(); stepFind(e.nativeEvent?.shiftKey ? "newer" : "older"); }
                else if (k === "Escape") { e.preventDefault?.(); closeFind(); }
              }} />
            <T v="small" muted style={{ fontSize: 12 }} testID="find-count">{query ? (matches.length ? `${hitAt + 1} of ${matches.length}` : "No matches") : ""}</T>
            <IconBtn icon="chevron-up" label="Older match" size={17} onPress={() => stepFind("older")} />
            <IconBtn icon="chevron-down" label="Newer match" size={17} onPress={() => stepFind("newer")} />
            <IconBtn icon="x" label="Close find" size={17} onPress={closeFind} />
          </View>
        ) : null}
      </View>
      <SessionSheet threadId={organising ? id : null} onClose={() => setOrganising(false)} />
      {shownRun && !onSubagent ? <SubagentSheet run={shownRun} id={subSheet} onClose={() => setSubSheet(null)} /> : null}
      <View style={{ flex: 1 }}>
      <FlatList
        ref={list}
        data={items}
        keyExtractor={(i) => i.key}
        style={{ flex: 1 }}
        contentContainerStyle={st.listContent}
        onLayout={() => followEnd()}
        onContentSizeChange={followEnd}
        onScroll={onScroll}
        onScrollBeginDrag={markUser}
        scrollEventThrottle={32}
        // Long sessions: draw more per batch so the jump to the end settles fast.
        initialNumToRender={20}
        maxToRenderPerBatch={20}
        windowSize={15}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
          setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.3, animated: true }), 150);
        }}
        ListEmptyComponent={
          <Empty icon={agent ? "cpu" : "edit-3"} title={agent ? `Ask ${agent.name} to do something` : "A thread for your own notes"}
            body={agent ? (agent.vault || agent.key === "notes" ? "Dictate or type something for today's note, or ask a question about your notes. Answers cite the notes they came from." : agent.kind === "claude" ? (mode ? `${MODE[mode].label} mode: ${modeWords(mode, agent).short} Change it with the switch above the message box.` : "Ask for something in its working directory. File edits and shell commands wait for your approval.") : "Try “deploy the staging fix” to see an approval, or ask a question with a “?”.") : "Messages here sync to every device. No agent is listening."} />
        }
        renderItem={({ item }) => {
          // Find: every match is outlined, the one Find is on more strongly.
          if (matchSet.has(item.key)) {
            const current = item.key === hitKey;
            return (
              <View style={[st.hit, current && st.hitCurrent]} testID={current ? "find-current" : undefined}>
                {item.kind === "message" ? <Bubble m={item.message} pending={!serverMessages[item.message.id]} query={query} current={current} />
                  : item.kind === "approval" ? <View style={st.inlineApproval}><ApprovalCard approval={item.approval} now={now} /></View> : null}
              </View>
            );
          }
          if (item.kind === "message") return <Bubble m={item.message} pending={!serverMessages[item.message.id]} />;
          if (item.kind === "approval") return <View style={st.inlineApproval}><ApprovalCard approval={item.approval} now={now} /></View>;
          if (item.kind === "stream") return <StreamBubble text={item.text} />;
          return <WorkingLine name={agent?.name} imageWork={imageWork} />;
        }}
      />
      {away && items.length ? (
        <Pressable onPress={() => toLatest(true)} style={({ hovered }: any) => [st.latest, hovered && { backgroundColor: color.surface3 }]}
          accessibilityRole="button" accessibilityLabel="Jump to the latest message" testID="jump-latest">
          <Icon name="arrow-down" size={15} tone={color.text} />
          <T v="small" tone={color.text}>Latest</T>
        </Pressable>
      ) : null}
      </View>
      <Composer
        onSend={send}
        working={!!liveRun && !!agent}
        placeholder={agent ? `Message ${agent.name}` : "Write a message"}
        attach={{ refusal: pictures.refusal }}
        accessory={agent ? (
          // Above the message box, always: how much the agent may do alone, and what the next reply runs on.
          // The hint sits beside the two switches when there is room and wraps under them on a phone.
          <View style={st.accessory}>
            {mode ? (
              <ModeSwitch mode={mode} override={thread.mode ?? null} agentDefault={effectiveMode(agent, null) ?? "manual"} modes={modes}
                live={!!liveRun} liveMode={liveRun?.mode ?? null} mail={!!agent.gmail} notes={!!agent.vault || agent.key === "notes"}
                onChange={(next) => void mutate("mode.set", { scope: "thread", id, mode: next })} />
            ) : null}
            <ModelSwitch thread={thread} agent={agent} live={!!liveRun} liveModel={liveRun?.model ?? null} hasHistory={thread.lastRunStatus != null || !!lastRun} />
            {/* Which folders the agent has here: the one it works in, and any next to it. Only for an agent that takes folders. */}
            <FoldersSwitch thread={thread} agent={agent} project={project} live={!!liveRun} hasHistory={thread.lastRunStatus != null || !!lastRun} />
            {/* Who makes images in this session: only for an agent whose connector offers image tools. */}
            <ImagesSwitch thread={thread} agent={agent} project={project} />
            {composerHint ? <T v="small" muted numberOfLines={2} style={st.accessoryHint}>{composerHint}</T> : null}
          </View>
        ) : undefined}
      />
    </KeyboardAvoidingView>
  );
}

/**
 * A session. On desktop (a wide window) Files and Terminal open in a panel beside the chat, so the owner can work in
 * the files or the shell and keep talking to the agent; the panel can take the whole window and come back. On a
 * phone they open on a screen of their own (app/workspace.tsx).
 */
export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { wide } = useLayout();
  const [dock, setDock] = useState<WorkspaceAsk | null>(null);
  const [expanded, setExpanded] = useState(false);
  const pane = useRef<WorkspacePaneHandle>(null);
  const docked = !!dock && wide;
  // A sub-agent opened from the strip: a panel beside the chat (it covers the workspace panel while open, which stays mounted).
  const [sub, setSub] = useState<{ runId: string; id: string } | null>(null);
  const subRun = useOne("runs", sub?.runId);
  const showSub = wide && !!sub && !!subRun;
  useEffect(() => setSub(null), [id]);
  const openSub = useCallback((runId: string, subId: string) => setSub((cur) => (cur?.id === subId ? null : { runId, id: subId })), []);

  const openWorkspace = useCallback((ask: WorkspaceAsk) => {
    if (!wide || Platform.OS !== "web") {
      router.push(`/workspace?agent=${encodeURIComponent(ask.agentId)}${ask.path ? `&path=${encodeURIComponent(ask.path)}` : ""}${ask.terminal ? "&terminal=1" : ""}` as any);
      return;
    }
    // Already open on that machine: show the pane that was asked for (the open files and terminals stay).
    if (dock && dock.agentId === ask.agentId) {
      if (ask.terminal) pane.current?.showTerminal();
      else pane.current?.showFiles();
      return;
    }
    setDock(ask);
  }, [wide, dock]);

  const closeDock = useCallback(() => {
    setDock(null);
    setExpanded(false);
  }, []);
  const toggleExpand = useCallback(() => setExpanded((e) => !e), []);

  return (
    <Split
      show="detail"
      hideList={docked || showSub}
      list={<SessionList selectedId={id} />}
      detail={
        <View style={{ flex: 1, flexDirection: "row", minWidth: 0 }}>
          {/* The chat stays mounted while the workspace has the whole window, so nothing typed is lost. */}
          <View style={[{ flex: 1, minWidth: 0 }, (docked || showSub) && { minWidth: 340 }, docked && expanded && !showSub && { display: "none" }]}>
            <Thread id={id} key={id} onWorkspace={openWorkspace} onSubagent={wide ? openSub : undefined} openSubagent={sub?.id ?? null} />
          </View>
          {showSub ? (
            <View style={{ flex: 1, minWidth: 0, maxWidth: 640, borderLeftWidth: 1, borderLeftColor: color.border }}>
              <SubagentPanel run={subRun!} id={sub!.id} onClose={() => setSub(null)} />
            </View>
          ) : null}
          {docked ? (
            <View style={[{ flex: expanded ? 1 : 1.35, minWidth: 0, borderLeftWidth: 1, borderLeftColor: color.border }, showSub && { display: "none" }]} testID="workspace-dock">
              <WorkspacePane ref={pane} key={dock!.agentId} agentId={dock!.agentId} path={dock!.path} terminal={dock!.terminal}
                onClose={closeDock} docked expanded={expanded} onExpand={toggleExpand} />
            </View>
          ) : null}
        </View>
      }
    />
  );
}

const st = StyleSheet.create({
  head: { paddingHorizontal: space.lg, borderBottomWidth: 1, borderBottomColor: color.border },
  runBar: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingBottom: space.sm },
  accessory: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.sm, rowGap: 6 },
  accessoryHint: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 },
  listContent: { padding: space.lg, gap: space.sm, flexGrow: 1, width: "100%", maxWidth: 860, alignSelf: "center" },
  inlineApproval: { marginVertical: space.xs, maxWidth: 560, width: "100%" },
  findBar: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.md, marginBottom: space.sm, borderWidth: 1, borderColor: color.border, borderRadius: radius.md, backgroundColor: color.surface },
  findInput: { flex: 1, minWidth: 0, color: color.text, fontSize: 15, height: 40, outlineStyle: "none" } as any,
  hit: { borderRadius: radius.lg + 3, borderWidth: 1, borderColor: tint(color.accent, 0.3), padding: 2 },
  hitCurrent: { borderWidth: 2, borderColor: color.accent },
  latest: {
    position: "absolute", bottom: space.md, right: space.lg, flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: space.md, height: 34, borderRadius: radius.pill, backgroundColor: color.surface2, borderWidth: 1, borderColor: color.border,
  },
});
