import React, { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import { color, font, radius, space, tint } from "../theme";
import type { NoteBody } from "../vault/cache";
import { isStaleSave, saveNote } from "../vault/vault";
import { showToast } from "../sync/session";
import { ConfirmDialog } from "./bits";
import { Btn, Icon, T } from "./ui";
import { isMac } from "../useShortcuts";

/**
 * The owner edits a note's markdown in the app. Save (Ctrl+S) sends the whole text with the hash it was opened at: the
 * connector writes it only if nobody changed the note since (Obsidian, the agent), then commits it as the owner, and the
 * note renders again. Cancel (Esc) asks before throwing away changes. Nothing is saved while typing.
 */
export function NoteEditor({ path, note, onSaved, onClose, onReload }: {
  path: string; note: NoteBody; onSaved: (note: NoteBody) => void; onClose: () => void;
  /** The note changed elsewhere: drop the draft and open the note as it is now. */
  onReload: () => void;
}) {
  const [draft, setDraft] = useState(note.text);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const dirty = draft !== note.text;

  const save = async () => {
    if (saving || stale) return;
    if (!dirty) return onClose();
    setSaving(true);
    setError(null);
    try {
      const r = await saveNote(path, draft, note.hash);
      showToast("Note saved", r.unchanged ? "Nothing had changed." : r.commit ? `Committed ${r.commit.slice(0, 7)}; pushed with the next sync.` : "Saved (the vault has no git repository).", "ok");
      onSaved(r.note);
    } catch (err) {
      if (isStaleSave(err)) setStale(true);
      else setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const cancel = () => (dirty ? setConfirmDiscard(true) : onClose());

  // Keys while the box has focus: Ctrl+S saves (and does not open the browser's Save dialog), Esc cancels.
  const keys = useRef({ save, cancel });
  keys.current = { save, cancel };
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = input.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        void keys.current.save();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        keys.current.cancel();
      }
    };
    node.addEventListener("keydown", onKey);
    return () => node.removeEventListener("keydown", onKey);
  }, []);

  return (
    <View style={st.wrap} testID="note-editor">
      <View style={st.bar}>
        <Icon name="edit-3" size={14} tone={color.textDim} />
        <T v="small" style={{ flex: 1 }} numberOfLines={1}>
          {saving ? "Saving…" : dirty ? "Editing · not saved" : "Editing"}
          {Platform.OS === "web" ? <T v="small" muted>{`  ·  ${isMac ? "⌘" : "Ctrl"}+S saves, Esc cancels`}</T> : null}
        </T>
        <Btn small label="Cancel" onPress={cancel} testID="note-edit-cancel" />
        <Btn small kind="primary" icon="check" label="Save" onPress={() => void save()} disabled={saving || stale || !dirty} testID="note-edit-save" />
      </View>
      {stale ? (
        <View style={[st.notice, { borderColor: tint(color.warn, 0.5), backgroundColor: tint(color.warn, 0.08) }]} testID="note-edit-stale">
          <T v="small" tone={color.warn} style={{ flex: 1 }}>
            This note changed since you opened it (in Obsidian or by the agent), so nothing was saved. Copy your text if you need it, then reload the note and make the change again.
          </T>
          <Btn small icon="refresh-cw" label="Reload note" onPress={onReload} />
        </View>
      ) : error ? (
        <View style={[st.notice, { borderColor: tint(color.danger, 0.5) }]}><T v="small" tone={color.danger} style={{ flex: 1 }}>{error}</T></View>
      ) : null}
      <TextInput
        ref={input}
        value={draft}
        onChangeText={setDraft}
        multiline
        autoFocus
        editable={!saving}
        spellCheck
        autoCapitalize="sentences"
        textAlignVertical="top"
        accessibilityLabel={`Markdown of ${path}`}
        style={st.input}
        testID="note-edit-input"
      />
      <ConfirmDialog visible={confirmDiscard} title="Discard your changes?" body="Your edits to this note have not been saved." confirmLabel="Discard"
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
        onCancel={() => setConfirmDiscard(false)} />
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { flex: 1, paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.md, gap: space.sm, width: "100%", maxWidth: 900, alignSelf: "center" },
  bar: { flexDirection: "row", alignItems: "center", gap: space.sm },
  notice: { flexDirection: "row", alignItems: "center", gap: space.md, borderWidth: 1, borderRadius: radius.md, padding: space.md },
  input: {
    flex: 1, minHeight: 320, color: color.text, backgroundColor: color.surface, borderWidth: 1, borderColor: color.borderStrong, borderRadius: radius.md,
    padding: space.md, fontFamily: font.mono, fontSize: 14, lineHeight: 21, outlineStyle: "none",
  } as any,
});
