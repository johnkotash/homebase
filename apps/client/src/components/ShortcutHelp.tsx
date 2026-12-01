import React, { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { SHORTCUTS, keysLabel } from "../shortcuts";
import { isMac, useShortcut } from "../useShortcuts";
import { color, radius, space } from "../theme";
import { Sheet } from "./Sheet";
import { T } from "./ui";

/** Ctrl+/ (Cmd+/ on a Mac): the keyboard shortcuts, in a sheet. Desktop app and browser only. */
export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  useShortcut("help", () => setOpen((o) => !o), { priority: -1 });
  if (Platform.OS !== "web") return null;
  return (
    <Sheet visible={open} title="Keyboard shortcuts" subtitle="Desktop app and browser" onClose={() => setOpen(false)} testID="shortcut-help">
      <View style={{ gap: 2 }}>
        {SHORTCUTS.map((s) => (
          <View key={s.keys} style={st.row}>
            <View style={st.keys}><T v="mono" style={{ fontSize: 12 }} tone={color.text}>{keysLabel(s.keys, isMac)}</T></View>
            <T v="small" style={{ flex: 1 }} tone={color.textDim}>{s.what}</T>
          </View>
        ))}
      </View>
    </Sheet>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: 6 },
  keys: { minWidth: 170, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.sm, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface2, alignSelf: "flex-start" },
});
