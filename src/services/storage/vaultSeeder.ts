import { Note, VaultProfile } from '../../types/note';
import { DEFAULT_PROFILE_ID } from '../profileManager';

export const WELCOME_NOTE_ID = 'welcome';
export const WELCOME_NOTE_TITLE = 'Welcome to NoteNotes';

export const WELCOME_CHEAT_SHEET_CONTENT = `# Welcome to NoteNotes

Your fast, private, local-first Markdown knowledge base for desktop and mobile.

## Isolated Vaults & Quick Note
- **Switch or Create Vaults:** Use the top-left Vault Switcher to keep **Main**, **Work**, **Education**, or custom vaults completely isolated with their own notes, theme, and color badge.
- **Quick Note Mini Window:** Press \`Alt+Q\` (or type \`;qn;\`) anywhere in the editor to capture thoughts fast with breadcrumb folder targeting without leaving your flow.

## Markdown & Table Shortcuts
- **Formatting:** Headings (\`# \` + space), **Bold** (\`Ctrl+B\`), *Italic* (\`Ctrl+I\`), and inline \`\` \`code\` \`\` snippets.
- **Lists & Indentation:** Start a bullet list with \`- \` + space, press \`Tab\` / \`Shift+Tab\` to indent or outdent, and press \`Enter\` twice to exit a list.
- **Clickable Tasks:** Type \`- [ ]\` (or press \`Ctrl+Shift+X\`) to create interactive tasks tracked in **Global Tasks** (\`Ctrl+T\`).
- **Interactive Tables:** Insert any size from the **10×10 Grid Table Picker** in the toolbar (or type \`/table\`); header row cells auto-clear default labels on your first keystroke, and \`Tab\` / \`Enter\` move smoothly between cells.

## Navigation, Hotstrings & Safe Sync
- **Breadcrumb Note Mover:** Press \`Ctrl+Shift+M\` (or right-click any note) to drill down or create subfolders and move one or many selected notes (\`Ctrl+Click\` / \`Shift+Click\`) at once.
- **Search & Commands:** Press \`Ctrl+F\` / \`Ctrl+H\` to Find & Replace inside a note, type \`/\` for Slash Commands, or use built-in hotstrings like \`;l;\` (divider), \`;qn;\` (Quick Note), and \`;meet;\` (meeting template).
- **Cloud Sync & Backup:** Connect **Google Drive**, **Dropbox**, WebDAV, S3, or a local folder in **Options → Sync & Backup**—every vault backs up safely into its own isolated \`NoteNotes_Backup/<profile>/\` folder.
`;

export function isMainVaultProfile(
  profileOrId?: Pick<VaultProfile, 'id' | 'slug'> | string | null
): boolean {
  if (!profileOrId) return false;
  if (typeof profileOrId === 'string') {
    return profileOrId === DEFAULT_PROFILE_ID || profileOrId === 'main';
  }
  return profileOrId.id === DEFAULT_PROFILE_ID || profileOrId.id === 'main';
}

export function createWelcomeCheatSheetNote(now = Date.now()): Note {
  return {
    id: WELCOME_NOTE_ID,
    title: WELCOME_NOTE_TITLE,
    content: WELCOME_CHEAT_SHEET_CONTENT,
    notebook: '',
    tags: [],
    pinned: false,
    trash: false,
    createdAt: now,
    updatedAt: now,
    rev: 1,
  };
}

export function getInitialSeedNotesForProfile(
  profileOrId?: Pick<VaultProfile, 'id' | 'slug'> | string | null,
  now = Date.now()
): Note[] {
  return isMainVaultProfile(profileOrId) ? [createWelcomeCheatSheetNote(now)] : [];
}

export function getInitialActiveNoteIdForProfile(
  profileOrId?: Pick<VaultProfile, 'id' | 'slug'> | string | null
): string {
  return isMainVaultProfile(profileOrId) ? WELCOME_NOTE_ID : '';
}

export function getInitialOpenTabsForProfile(
  profileOrId?: Pick<VaultProfile, 'id' | 'slug'> | string | null
): string[] {
  return isMainVaultProfile(profileOrId) ? [WELCOME_NOTE_ID] : [];
}
