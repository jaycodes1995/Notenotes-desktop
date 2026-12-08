import { Note } from './note';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  main?: string;
  css?: string;
  minAppVersion?: string;
  category?: string;
}

export interface InstalledPluginRecord {
  id: string;
  manifest: PluginManifest;
  code?: string;
  css?: string;
  source: 'local-file' | 'electron-dir' | 'github-registry';
  folderName?: string;
  registryRepo?: string;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  lastError?: string | null;
}

export interface ElectronLocalPluginPackage {
  folderName: string;
  manifest: Partial<PluginManifest> & { name?: string };
  code?: string;
  css?: string;
}

export interface CommunityRegistryPlugin {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  minAppVersion?: string;
  category: string;
  repoFullName?: string;
  defaultBranch?: string;
  htmlUrl?: string;
  stars: number;
  source: 'curated' | 'github-topic';
  manifestUrl?: string;
  mainUrl?: string;
  cssUrl?: string;
  mainFile?: string;
  cssFile?: string;
}

export interface PluginSlashCommand {
  key: string;
  pluginId: string;
  trigger: string;
  label: string;
  icon: string;
  description?: string;
  insertText?: string | (() => string);
  onExecute?: () => unknown;
}

export interface PluginEditorAction {
  key: string;
  pluginId: string;
  id: string;
  label: string;
  icon?: string;
  shortcut?: string;
  run: (activeNote: Note | null) => unknown;
}

export interface PluginNoteTransformer {
  key: string;
  pluginId: string;
  id: string;
  label: string;
  transformMarkdown: (md: string) => string | Promise<string>;
}

export interface PluginMarkdownPostProcessorContext {
  noteId?: string;
  noteTitle?: string;
  mode: 'preview';
}

export interface PluginMarkdownPostProcessor {
  key: string;
  pluginId: string;
  process: (text: string, context: PluginMarkdownPostProcessorContext) => string | void;
}

export interface PluginVaultSnapshotNote {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly notebook: string;
  readonly tags: readonly string[];
}

export interface PluginVaultAPI {
  getActiveProfileName: () => string;
  getActiveNote: () => PluginVaultSnapshotNote | null;
  appendToActiveNote: (text: string) => Promise<boolean>;
  createNote: (options: {
    title?: string;
    content?: string;
    notebook?: string;
    isTodo?: boolean;
  }) => Promise<string | null>;
}

export interface NoteNotesPluginAPI {
  registerSlashCommand: (options: {
    command?: string;
    trigger?: string;
    label: string;
    icon?: string;
    description?: string;
    insertText?: string | (() => string);
    onExecute?: () => unknown;
  }) => void;
  registerEditorAction: (options: {
    id: string;
    label: string;
    icon?: string;
    shortcut?: string;
    onClick?: (activeNote: Note | null) => unknown;
    run?: (activeNote: Note | null) => unknown;
  }) => void;
  registerNoteTransformer: (options: {
    id: string;
    label: string;
    transformMarkdown: (md: string) => string | Promise<string>;
  }) => void;
  registerMarkdownPostProcessor: (
    processor: (text: string, context: PluginMarkdownPostProcessorContext) => string | void
  ) => void;
  registerCustomCSS: (pluginId: string, cssString?: string) => void;
  showNotice: (message: string) => void;
  vault: PluginVaultAPI;
}

export interface NoteNotesPluginHooks {
  onLoad?: (api: NoteNotesPluginAPI) => void | Promise<void>;
  onload?: (api: NoteNotesPluginAPI) => void | Promise<void>;
  onUnload?: () => void | Promise<void>;
  onunload?: () => void | Promise<void>;
  manifest?: Partial<PluginManifest>;
}

export interface PluginRuntimeSnapshot {
  communityPluginsEnabled: boolean;
  plugins: InstalledPluginRecord[];
  slashCommands: PluginSlashCommand[];
  editorActions: PluginEditorAction[];
  noteTransformers: PluginNoteTransformer[];
  markdownPostProcessors: PluginMarkdownPostProcessor[];
  activeCssPluginIds: string[];
  desktopPluginsDir: string | null;
}
