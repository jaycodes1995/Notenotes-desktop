import {
  CustomHotstring,
  EditorPreferences,
  HotstringMap,
  ShortcutActionId,
  ShortcutDefinition,
  ShortcutMap,
} from '../types/note';

export const DEFAULT_EDITOR_PREFS: EditorPreferences = {
  fontSize: 14,
  lineNumbers: false,
  wordWrap: true,
  spellCheck: true,
  showRichToolbar: true,
  sortBy: 'updatedAt',
  sortOrder: 'desc',
  pinnedFirst: true,
  autoCleanDuplicates: true,
  autoCleanupDuplicateTrash: false,
};

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  // App & Workspace Navigation
  { id: 'app.commandPalette', label: 'Command Palette', category: 'app', defaultKeys: 'Ctrl+K', description: 'Quickly search notes and trigger commands' },
  { id: 'app.globalTasks', label: 'Global Tasks Aggregator', category: 'app', defaultKeys: 'Ctrl+T', description: 'View and toggle all checklist tasks across notes' },
  { id: 'app.knowledgeGraph', label: 'Knowledge Graph', category: 'app', defaultKeys: 'Ctrl+G', description: 'Visualize WikiLink connections across your vault' },
  { id: 'app.vaultStats', label: 'Vault Statistics & Info', category: 'app', defaultKeys: 'Alt+S', description: 'Inspect word counts, links, orphans, and vault metrics' },
  { id: 'app.syncNow', label: 'Sync Now', category: 'app', defaultKeys: 'Ctrl+S', description: 'Trigger manual cloud/local sync' },
  { id: 'app.toggleSidebar', label: 'Toggle Notebooks Sidebar', category: 'app', defaultKeys: 'Alt+B', description: 'Show or collapse the left notebooks & tags sidebar' },
  { id: 'app.toggleNoteList', label: 'Toggle Note List Pane', category: 'app', defaultKeys: 'Alt+L', description: 'Show or collapse the middle note list column' },
  { id: 'app.toggleInspector', label: 'Toggle Note Inspector', category: 'app', defaultKeys: 'Alt+I', description: 'Show or collapse the right inspector panel' },
  { id: 'app.cycleLayout', label: 'Cycle Editor Layout', category: 'app', defaultKeys: 'Ctrl+L', description: 'Switch between Split, Edit, and Preview modes' },
  { id: 'app.openOptions', label: 'Options & Keyboard Shortcuts', category: 'app', defaultKeys: 'Ctrl+,', description: 'Open Joplin note options, hotkeys, and hotstrings' },

  // Joplin Note Options
  { id: 'note.newNote', label: 'New Note', category: 'note', defaultKeys: 'Ctrl+N', defaultHotstring: ';new;', description: 'Create a new Markdown note' },
  { id: 'note.newTodo', label: 'New To-do Note', category: 'note', defaultKeys: 'Ctrl+Shift+N', defaultHotstring: ';newtodo;', description: 'Create a new Joplin-style To-do note' },
  { id: 'note.toggleTodoDone', label: 'Toggle To-do Completed', category: 'note', defaultKeys: 'Ctrl+Alt+Enter', defaultHotstring: '', description: 'Mark active To-do as completed or open' },
  { id: 'note.duplicate', label: 'Duplicate Active Note', category: 'note', defaultKeys: 'Ctrl+Shift+D', defaultHotstring: ';dup;', description: 'Create an exact copy of the active note' },
  { id: 'note.togglePin', label: 'Pin / Unpin Note', category: 'note', defaultKeys: 'Alt+P', defaultHotstring: '', description: 'Toggle favorite/pinned status on active note' },
  { id: 'note.toggleLock', label: 'Lock / Unlock Note', category: 'note', defaultKeys: 'Alt+Shift+L', defaultHotstring: '', description: 'Toggle read-only lock protection on active note' },
  { id: 'note.properties', label: 'Note Properties & History', category: 'note', defaultKeys: 'Alt+Enter', defaultHotstring: '', description: 'Inspect metadata, due date, author, and revision snapshots' },
  { id: 'note.findInNote', label: 'Find & Replace in Note', category: 'note', defaultKeys: 'Ctrl+F', defaultHotstring: '', description: 'Open in-note search and replace bar' },
  { id: 'note.exportMarkdown', label: 'Export Note as Markdown', category: 'note', defaultKeys: 'Ctrl+Shift+E', defaultHotstring: '', description: 'Download the active note as a .md file' },

  // Joplin Rich Markdown Tools (with Hotkey + Hotstring triggers)
  { id: 'md.bold', label: 'Bold', category: 'markdown', defaultKeys: 'Ctrl+B', defaultHotstring: ';b;', description: 'Wrap selection with **bold**' },
  { id: 'md.italic', label: 'Italic', category: 'markdown', defaultKeys: 'Ctrl+I', defaultHotstring: ';i;', description: 'Wrap selection with *italic*' },
  { id: 'md.strikethrough', label: 'Strikethrough', category: 'markdown', defaultKeys: 'Alt+Shift+5', defaultHotstring: ';s;', description: 'Wrap selection with ~~strikethrough~~' },
  { id: 'md.highlight', label: 'Highlight (==mark==)', category: 'markdown', defaultKeys: 'Ctrl+Shift+H', defaultHotstring: ';hl;', description: 'Wrap selection with ==highlight==' },
  { id: 'md.inlineCode', label: 'Inline Code', category: 'markdown', defaultKeys: 'Ctrl+E', defaultHotstring: ';c;', description: 'Wrap selection with `code`' },
  { id: 'md.codeBlock', label: 'Code Block', category: 'markdown', defaultKeys: 'Ctrl+Shift+C', defaultHotstring: ';cb;', description: 'Insert fenced ``` code block' },
  { id: 'md.h1', label: 'Heading 1', category: 'markdown', defaultKeys: 'Ctrl+1', defaultHotstring: ';h1;', description: 'Toggle # Heading 1 on current line' },
  { id: 'md.h2', label: 'Heading 2', category: 'markdown', defaultKeys: 'Ctrl+2', defaultHotstring: ';h2;', description: 'Toggle ## Heading 2 on current line' },
  { id: 'md.h3', label: 'Heading 3', category: 'markdown', defaultKeys: 'Ctrl+3', defaultHotstring: ';h3;', description: 'Toggle ### Heading 3 on current line' },
  { id: 'md.bulletList', label: 'Bulleted List', category: 'markdown', defaultKeys: 'Ctrl+Shift+8', defaultHotstring: ';ul;', description: 'Toggle - bullet list prefix' },
  { id: 'md.orderedList', label: 'Numbered List', category: 'markdown', defaultKeys: 'Ctrl+Shift+7', defaultHotstring: ';ol;', description: 'Toggle 1. numbered list prefix' },
  { id: 'md.checkbox', label: 'Checkbox / Task Item', category: 'markdown', defaultKeys: 'Ctrl+Shift+9', defaultHotstring: ';todo;', description: 'Toggle - [ ] task checkbox' },
  { id: 'md.blockquote', label: 'Blockquote', category: 'markdown', defaultKeys: 'Ctrl+Shift+Q', defaultHotstring: ';q;', description: 'Toggle > blockquote prefix' },
  { id: 'md.link', label: 'Insert Hyperlink', category: 'markdown', defaultKeys: 'Alt+K', defaultHotstring: ';lnk;', description: 'Insert [label](url) link' },
  { id: 'md.wikilink', label: 'Insert WikiLink', category: 'markdown', defaultKeys: 'Alt+[', defaultHotstring: ';wl;', description: 'Insert [[Internal Note Link]]' },
  { id: 'md.image', label: 'Insert Image', category: 'markdown', defaultKeys: 'Ctrl+Shift+M', defaultHotstring: ';img;', description: 'Insert ![alt](url) or upload local image' },
  { id: 'md.table', label: 'Insert Table', category: 'markdown', defaultKeys: 'Ctrl+Alt+T', defaultHotstring: ';tbl;', description: 'Insert Markdown table grid' },
  { id: 'md.hr', label: 'Horizontal Divider', category: 'markdown', defaultKeys: 'Ctrl+Shift+-', defaultHotstring: ';l;', description: 'Insert --- horizontal rule' },
  { id: 'md.mathInline', label: 'Inline Math ($...$)', category: 'markdown', defaultKeys: 'Alt+Shift+M', defaultHotstring: ';mi;', description: 'Wrap selection with inline KaTeX math' },
  { id: 'md.mathBlock', label: 'Math Block ($$...$$)', category: 'markdown', defaultKeys: 'Ctrl+M', defaultHotstring: ';math;', description: 'Insert display KaTeX math block' },
  { id: 'md.mermaid', label: 'Mermaid Diagram', category: 'markdown', defaultKeys: 'Alt+M', defaultHotstring: ';mmd;', description: 'Insert Mermaid diagram block' },
  { id: 'md.callout', label: 'Callout / Admonition', category: 'markdown', defaultKeys: 'Alt+C', defaultHotstring: ';call;', description: 'Insert Joplin/Obsidian [!NOTE] callout' },
  { id: 'md.footnote', label: 'Insert Footnote', category: 'markdown', defaultKeys: 'Alt+F', defaultHotstring: ';fn;', description: 'Insert [^1] footnote reference and definition' },
  { id: 'md.subscript', label: 'Subscript (~sub~)', category: 'markdown', defaultKeys: 'Alt+_', defaultHotstring: ';sub;', description: 'Wrap selection with ~subscript~' },
  { id: 'md.superscript', label: 'Superscript (^sup^)', category: 'markdown', defaultKeys: 'Alt+^', defaultHotstring: ';sup;', description: 'Wrap selection with ^superscript^' },
  { id: 'md.toc', label: 'Insert [TOC]', category: 'markdown', defaultKeys: 'Alt+T', defaultHotstring: ';toc;', description: 'Insert Joplin dynamic Table of Contents' },
  { id: 'md.timestamp', label: 'Insert Date & Time', category: 'markdown', defaultKeys: 'Ctrl+Shift+T', defaultHotstring: ';ts;', description: 'Insert formatted current date and time' },
];

export const DEFAULT_CUSTOM_HOTSTRINGS: CustomHotstring[] = [
  {
    id: 'default_meeting',
    trigger: ';meet;',
    replacement: '## Meeting Notes\n- **Date**: \n- **Attendees**: \n- **Action Items**:\n  - [ ] ',
    description: 'Expand into a structured meeting template',
  },
];

export function getDefaultShortcutMap(): ShortcutMap {
  const map = {} as ShortcutMap;
  for (const def of SHORTCUT_DEFINITIONS) {
    map[def.id] = def.defaultKeys;
  }
  return map;
}

export function getDefaultHotstringMap(): HotstringMap {
  const map = {} as HotstringMap;
  for (const def of SHORTCUT_DEFINITIONS) {
    map[def.id] = def.defaultHotstring || '';
  }
  return map;
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

function normalizeKeyName(rawKey: string): string {
  if (!rawKey) return '';
  if (rawKey === ' ') return 'Space';
  if (rawKey === 'Escape') return 'Esc';
  if (rawKey.length === 1) return rawKey.toUpperCase();
  return rawKey.charAt(0).toUpperCase() + rawKey.slice(1);
}

export function normalizeComboFromEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  // Require at least one modifier or F-key for safe shortcuts
  const keyName = normalizeKeyName(e.key);
  const isFunctionKey = /^F\d{1,2}$/.test(keyName);
  if (parts.length === 0 && !isFunctionKey) return null;

  parts.push(keyName);
  return parts.join('+');
}

export function matchesShortcut(e: KeyboardEvent, binding?: string): boolean {
  if (!binding || !binding.trim()) return false;
  const combo = normalizeComboFromEvent(e);
  if (!combo) return false;

  const normalize = (s: string) =>
    s
      .split('+')
      .map(p => p.trim().toLowerCase())
      .filter(Boolean)
      .join('+');

  return normalize(combo) === normalize(binding);
}
