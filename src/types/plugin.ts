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
}

export interface InstalledPluginRecord {
  id: string;
  manifest: PluginManifest;
  code?: string;
  css?: string;
  source: 'local-file' | 'electron-dir';
  folderName?: string;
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

export interface PluginSlashCommand {
  key: string;
  pluginId: string;
  trigger: string;
  label: string;
  icon: string;
  description?: string;
  insertText: string | (() => string);
}

export interface PluginEditorAction {
  key: string;
  pluginId: string;
  id: string;
  label: string;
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

export interface NoteNotesPluginAPI {
  registerSlashCommand: (options: {
    trigger: string;
    label: string;
    icon?: string;
    description?: string;
    insertText: string | (() => string);
  }) => void;
  registerEditorAction: (options: {
    id: string;
    label: string;
    shortcut?: string;
    run: (activeNote: Note | null) => unknown;
  }) => void;
  registerNoteTransformer: (options: {
    id: string;
    label: string;
    transformMarkdown: (md: string) => string | Promise<string>;
  }) => void;
  registerCustomCSS: (pluginId: string, cssString: string) => void;
  showNotice?: (message: string) => void;
}

export interface NoteNotesPluginHooks {
  onLoad?: (api: NoteNotesPluginAPI) => void | Promise<void>;
  onUnload?: () => void | Promise<void>;
  manifest?: Partial<PluginManifest>;
}

export interface PluginRuntimeSnapshot {
  communityPluginsEnabled: boolean;
  plugins: InstalledPluginRecord[];
  slashCommands: PluginSlashCommand[];
  editorActions: PluginEditorAction[];
  noteTransformers: PluginNoteTransformer[];
  activeCssPluginIds: string[];
  desktopPluginsDir: string | null;
}
