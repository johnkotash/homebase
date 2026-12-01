/**
 * Keyboard shortcuts for the desktop app and the web client. Pure: which key press is which shortcut, and
 * which screen handles it. The window listener is in useShortcuts.ts; the list the owner sees is SHORTCUTS.
 *
 * In the desktop app every shortcut reaches the page (the window has no menu). In a browser, Ctrl+N and
 * Ctrl+1..6 may be kept by the browser itself.
 */
export type ShortcutId =
  | "new" | "find" | "searchAll" | "prevSession" | "nextSession" | "help" | "settings"
  | "tab1" | "tab2" | "tab3" | "tab4" | "tab5" | "tab6";

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/** Ctrl on Windows and Linux, Cmd on a Mac. */
const mod = (e: KeyLike) => !!(e.ctrlKey || e.metaKey);

export function matchShortcut(e: KeyLike): ShortcutId | null {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod(e) && !e.altKey) {
    if (e.shiftKey) {
      if (k === "f") return "searchAll";
      return null;
    }
    if (k === "n") return "new";
    if (k === "f") return "find";
    if (k === "k") return "searchAll";
    if (k === "/" || k === "?") return "help";
    if (k === ",") return "settings";
    if (/^[1-6]$/.test(k)) return `tab${k}` as ShortcutId;
    return null;
  }
  if (e.altKey && !mod(e) && !e.shiftKey) {
    if (k === "ArrowUp") return "prevSession";
    if (k === "ArrowDown") return "nextSession";
  }
  return null;
}

/** What the owner sees in the shortcut list (Ctrl+/). `keys` uses "Mod" for Ctrl, or Cmd on a Mac. */
export const SHORTCUTS: Array<{ keys: string; what: string }> = [
  { keys: "Mod+N", what: "New session. On the Projects screen: new project" },
  { keys: "Mod+F", what: "Find in this session" },
  { keys: "Mod+Shift+F  or  Mod+K", what: "Search all sessions" },
  { keys: "Alt+Up / Alt+Down", what: "Previous / next session in the list" },
  { keys: "Mod+1 … Mod+6", what: "Home, Inbox, Sessions, Projects, Agents, Notes" },
  { keys: "Mod+,", what: "Settings" },
  { keys: "Mod+D", what: "Dictate into the message box" },
  { keys: "Enter / Shift+Enter", what: "In Find: older / newer match" },
  { keys: "Esc", what: "Close Find" },
  { keys: "Mod+/", what: "This list" },
];

export const keysLabel = (keys: string, mac: boolean) => keys.replace(/Mod/g, mac ? "Cmd" : "Ctrl");

// ---------------------------------------------------------------- who handles a shortcut

type Handler = () => void;
interface Entry { id: ShortcutId; handler: Handler; priority: number; seq: number }

/**
 * Screens register handlers while they are on screen. The highest priority wins; between equals, the one
 * registered last (the screen opened last). A session's Find (priority 10) beats the session list's (0).
 */
export class ShortcutRegistry {
  private entries: Entry[] = [];
  private seq = 0;

  add(id: ShortcutId, handler: Handler, priority = 0): () => void {
    const entry: Entry = { id, handler, priority, seq: ++this.seq };
    this.entries.push(entry);
    return () => {
      this.entries = this.entries.filter((x) => x !== entry);
    };
  }

  handlerFor(id: ShortcutId): Handler | null {
    let best: Entry | null = null;
    for (const e of this.entries) if (e.id === id && (!best || e.priority > best.priority || (e.priority === best.priority && e.seq > best.seq))) best = e;
    return best?.handler ?? null;
  }
}

export const shortcuts = new ShortcutRegistry();

/** Moves through a list by one step from the selected id. Returns null at either end or when nothing is selected and the list is empty. */
export function stepThrough(ids: string[], selected: string | undefined, dir: 1 | -1): string | null {
  if (!ids.length) return null;
  const i = selected ? ids.indexOf(selected) : -1;
  if (i < 0) return dir === 1 ? ids[0] : ids[ids.length - 1];
  const j = i + dir;
  return j >= 0 && j < ids.length ? ids[j] : null;
}
