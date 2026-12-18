export interface NoteRevision {
  rev: number;
  updatedAt: number;
  title: string;
  content: string;
}

export type NoteVersionTriggerType = 'auto' | 'manual' | 'pre-sync' | 'restore';

export interface NoteVersion {
  id: string;
  noteId: string;
  title: string;
  body: string;
  savedAt: number;
  triggerType: NoteVersionTriggerType;
  isPinned: boolean;
  userId?: string;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  notebook: string; // e.g. "Work/Projects", "Personal", "Inbox"
  tags: string[]; // e.g. ["ideas", "todo"]
  pinned: boolean;
  trash: boolean;
  isTrashed?: boolean;
  deletedAt?: number | null;
  updatedAt: number;
  createdAt?: number;
  rev: number;
  // Note options
  isTodo?: boolean;
  todoCompleted?: boolean;
  todoDue?: number | null;
  author?: string;
  sourceUrl?: string;
  locked?: boolean;
  contentHash?: string;
  driveFileId?: string;
  driveBackupFileId?: string;
  lastBackedUpAt?: number;
  history?: NoteRevision[];
}

export type NoteSortBy = 'updatedAt' | 'createdAt' | 'title' | 'words';
export type NoteSortOrder = 'desc' | 'asc';
export type AppThemePreset =
  | 'dark'
  | 'oled'
  | 'midnight'
  | 'nord'
  | 'catppuccin-mocha'
  | 'solarized-dark'
  | 'rose-pine'
  | 'gruvbox-dark'
  | 'light'
  | 'solarized-light'
  | 'catppuccin-latte'
  | 'everforest-light';
export type EditorFontFamily =
  | 'sans'
  | 'mono'
  | 'system-sans'
  | 'inter'
  | 'plex-sans'
  | 'atkinson'
  | 'jetbrains-mono'
  | 'fira-code'
  | 'plex-mono'
  | 'system-mono'
  | 'merriweather'
  | 'lora'
  | 'georgia-serif';
export type EditorWidthMode = 'centered' | 'full';

export interface EditorPreferences {
  fontSize: number;
  lineNumbers: boolean;
  wordWrap: boolean;
  spellCheck: boolean;
  showRichToolbar: boolean;
  sortBy: NoteSortBy;
  sortOrder: NoteSortOrder;
  pinnedFirst: boolean;
  autoCleanDuplicates: boolean;
  autoCleanupDuplicateTrash: boolean;
  theme?: AppThemePreset;
  editorFont?: EditorFontFamily;
  editorWidth?: EditorWidthMode;
  customCss?: string;
}

export type ShortcutCategory = 'app' | 'note' | 'markdown';

export type ShortcutActionId =
  | 'app.commandPalette'
  | 'app.globalTasks'
  | 'app.vaultStats'
  | 'app.syncNow'
  | 'app.toggleSidebar'
  | 'app.toggleNoteList'
  | 'app.toggleInspector'
  | 'app.cycleLayout'
  | 'app.openOptions'
  | 'app.openQuickNote'
  | 'note.newNote'
  | 'note.newTodo'
  | 'note.toggleTodoDone'
  | 'note.duplicate'
  | 'note.togglePin'
  | 'note.toggleLock'
  | 'note.properties'
  | 'note.moveToFolder'
  | 'note.findInNote'
  | 'note.exportMarkdown'
  | 'md.bold'
  | 'md.italic'
  | 'md.strikethrough'
  | 'md.highlight'
  | 'md.inlineCode'
  | 'md.codeBlock'
  | 'md.h1'
  | 'md.h2'
  | 'md.h3'
  | 'md.bulletList'
  | 'md.orderedList'
  | 'md.checkbox'
  | 'md.blockquote'
  | 'md.link'
  | 'md.wikilink'
  | 'md.image'
  | 'md.table'
  | 'md.hr'
  | 'md.mathInline'
  | 'md.mathBlock'
  | 'md.mermaid'
  | 'md.callout'
  | 'md.footnote'
  | 'md.subscript'
  | 'md.superscript'
  | 'md.toc'
  | 'md.timestamp';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  category: ShortcutCategory;
  defaultKeys: string;
  defaultHotstring?: string;
  description: string;
}

export type ShortcutMap = Record<ShortcutActionId, string>;
export type HotstringMap = Record<ShortcutActionId, string>;

export interface CustomHotstring {
  id: string;
  trigger: string;
  replacement: string;
  description?: string;
}

export type ProfileColorId =
  | 'cyan'
  | 'emerald'
  | 'blue'
  | 'indigo'
  | 'violet'
  | 'rose'
  | 'amber'
  | 'coral';

export type ProfileColorValue = ProfileColorId | (string & {});

export interface VaultProfile {
  id: string;
  slug: string;
  name: string;
  color: ProfileColorValue;
  createdAt: number;
  updatedAt: number;
  noteCount?: number;
  pinHash?: string;
}

export type SyncTargetType = 'local' | 'gdrive' | 'onedrive' | 'dropbox' | 'webdav' | 's3' | 'firebase' | 'none';
export type SyncMode = 'push' | 'pull';

export interface SyncConfig {
  target: SyncTargetType;
  syncMode?: SyncMode;
  rootBackupFolder?: string;
  profileSlug?: string;
  driveBackupProfileKey?: string;
  autoSync: boolean;
  autoBackupDriveEdits?: boolean;
  allowBackgroundSyncInTray?: boolean;
  resetToManualAfterPush?: boolean;
  syncIntervalMinutes: number;
  e2eeEnabled: boolean;
  e2eePassphrase?: string;
  // Optional secondary mirror backup target
  secondaryMirrorEnabled?: boolean;
  secondaryTarget?: SyncTargetType;
  // Provider specific settings
  localFolderPath?: string;
  gdriveAccessToken?: string;
  gdriveClientId?: string;
  gdriveFolderId?: string;
  gdriveFolderName?: string;
  driveBackupFolderId?: string;
  oneDriveAccessToken?: string;
  oneDriveClientId?: string;
  dropboxAccessToken?: string;
  dropboxClientId?: string;
  webdavUrl?: string;
  webdavUser?: string;
  webdavPass?: string;
  s3Endpoint?: string;
  s3Region?: string;
  s3Bucket?: string;
  s3AccessKey?: string;
  s3SecretKey?: string;
}

export interface SyncProgress {
  active: boolean;
  phase: 'idle' | 'scanning' | 'downloading' | 'uploading' | 'importing' | 'done' | 'error';
  stage?: string;
  current: number;
  total: number;
  percentage: number;
  message: string;
}

export interface DriveFolder {
  id: string;
  name: string;
  modifiedTime?: string;
}

export interface TaskItem {
  id: string;
  noteId: string;
  noteTitle: string;
  text: string;
  completed: boolean;
  lineIndex: number;
}

export interface DriveBackupStatus {
  state: 'idle' | 'paused' | 'backing-up' | 'up-to-date' | 'pending' | 'error';
  pendingCount: number;
  label: string;
  lastRunAt?: number;
}

export type SyncChannelPhase = 'idle' | 'syncing' | 'up-to-date' | 'paused' | 'error';

export interface SyncChannelStatus {
  target: SyncTargetType;
  label: string;
  status: SyncChannelPhase;
  statusText: string;
  progress: number;
  current: number;
  total: number;
  isPaused: boolean;
  lastSyncAt?: number;
  error?: string;
}

export interface BulkDeletePromptState {
  id: string;
  target: string;
  deleteCount: number;
  mode: SyncMode;
  summary: string;
}

export interface EmptyVaultSyncPromptState {
  id: string;
  mode: SyncMode;
  reason: string;
}

export interface BacklinkInfo {
  sourceNoteId: string;
  sourceTitle: string;
  snippet: string;
}

export interface ImportSkippedItem {
  name: string;
  folderPath: string;
  reason: string;
}

export interface CloudDirectoryImportSummary {
  notesCount: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  removedDuplicatesCount: number;
  failedCount: number;
  foldersCount: number;
  scannedSubfoldersCount: number;
  skippedItems: ImportSkippedItem[];
}

export type OptionsModalTab = 'options' | 'hotkeys' | 'plugins' | 'sync' | 'import' | 'about';
