import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { TABS } from "./layout/Shell";
import { matchShortcut, shortcuts, type ShortcutId } from "./shortcuts";

export const isMac = Platform.OS === "web" && typeof navigator !== "undefined" && /mac/i.test(navigator.platform ?? "");

// A shortcut that has to open a screen first ("new session" from Home): the screen takes it when it mounts.
let pending: ShortcutId | null = null;
export function takePending(id: ShortcutId): boolean {
  if (pending !== id) return false;
  pending = null;
  return true;
}

/** What a shortcut does when no screen on display handles it. Returns false to leave the key to the browser. */
function fallback(id: ShortcutId): boolean {
  if (id.startsWith("tab")) {
    const tab = TABS[Number(id.slice(3)) - 1];
    if (tab) router.navigate(tab.href as any);
    return !!tab;
  }
  switch (id) {
    case "new":
    case "searchAll":
      pending = id;
      router.navigate("/chats" as any);
      return true;
    case "settings":
      router.navigate("/settings" as any);
      return true;
    default:
      return false;
  }
}

/** Where keys belong to something else: the code editor and the terminal in the workspace keep their own Ctrl+F and Ctrl+N. */
const ownsKeys = (t: EventTarget | null) => !!(t as Element | null)?.closest?.(".cm-editor, .xterm, [data-own-keys]");
const inSheet = (t: EventTarget | null) => !!(t as Element | null)?.closest?.("[aria-modal=true]");

/** The one window listener, mounted at the root. Desktop app and browser only. */
export function useGlobalShortcuts() {
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const id = matchShortcut(e);
      if (!id || ownsKeys(e.target)) return;
      // A sheet on top has the keyboard; only the shortcut list opens over it.
      if (id !== "help" && inSheet(e.target)) return;
      const handler = shortcuts.handlerFor(id);
      if (handler) handler();
      else if (!fallback(id)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    // Capture: the shortcut works while the message box or a search box has the cursor.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/** Handles a shortcut while the component is on screen. The handler may change between renders. */
export function useShortcut(id: ShortcutId, handler: () => void, opts: { enabled?: boolean; priority?: number } = {}) {
  const live = useRef(handler);
  live.current = handler;
  const enabled = opts.enabled ?? true;
  useEffect(() => {
    if (!enabled || Platform.OS !== "web") return;
    return shortcuts.add(id, () => live.current(), opts.priority ?? 0);
  }, [id, enabled, opts.priority]);
}
