import { useSyncExternalStore } from 'react';
import { Note } from '../../types/note';
import {
  ElectronLocalPluginPackage,
  InstalledPluginRecord,
  NoteNotesPluginAPI,
  NoteNotesPluginHooks,
  PluginEditorAction,
  PluginManifest,
  PluginNoteTransformer,
  PluginRuntimeSnapshot,
  PluginSlashCommand,
} from '../../types/plugin';
import { getElectronDesktopBridge } from '../desktopTraySettings';

const PLUGINS_ENABLED_STORAGE_KEY = 'notenotes_community_plugins_enabled_v1';
const INSTALLED_PLUGINS_STORAGE_KEY = 'notenotes_installed_plugins_v1';
const MAX_PLUGIN_FILE_BYTES = 1024 * 1024; // 1 MB

type NoticeHandler = (message: string, tone?: 'success' | 'info') => void;

interface LoadedPluginEntry {
  recordId: string;
  hooks: NoteNotesPluginHooks;
}

let communityPluginsEnabled = false;
let installedPlugins: InstalledPluginRecord[] = [];
let desktopPluginsDir: string | null = null;
let initialized = false;
let noticeHandler: NoticeHandler | null = null;

const loadedInstances = new Map<string, LoadedPluginEntry>();
const slashCommandsMap = new Map<string, PluginSlashCommand>();
const editorActionsMap = new Map<string, PluginEditorAction>();
const noteTransformersMap = new Map<string, PluginNoteTransformer>();
const activeCssMap = new Map<string, string>();
const listeners = new Set<() => void>();

let cachedSnapshot: PluginRuntimeSnapshot = {
  communityPluginsEnabled: false,
  plugins: [],
  slashCommands: [],
  editorActions: [],
  noteTransformers: [],
  activeCssPluginIds: [],
  desktopPluginsDir: null,
};

function rebuildSnapshot(): void {
  cachedSnapshot = {
    communityPluginsEnabled,
    plugins: installedPlugins.map(p => ({ ...p, manifest: { ...p.manifest } })),
    slashCommands: Array.from(slashCommandsMap.values()),
    editorActions: Array.from(editorActionsMap.values()),
    noteTransformers: Array.from(noteTransformersMap.values()),
    activeCssPluginIds: Array.from(activeCssMap.keys()),
    desktopPluginsDir,
  };
}

function emitChange(): void {
  rebuildSnapshot();
  listeners.forEach(listener => {
    try {
      listener();
    } catch {
      // Never let a subscriber break runtime notifications
    }
  });
}

function sanitizeSlug(raw: string, fallback = 'plugin'): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function normalizeManifest(
  raw: Partial<PluginManifest> | undefined,
  fallbackId: string
): PluginManifest {
  const id = sanitizeSlug(raw?.id || raw?.name || fallbackId, fallbackId);
  return {
    id,
    name: typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
    version:
      typeof raw?.version === 'string' && raw.version.trim() ? raw.version.trim() : '1.0.0',
    author:
      typeof raw?.author === 'string' && raw.author.trim() ? raw.author.trim() : 'Community',
    description:
      typeof raw?.description === 'string' && raw.description.trim()
        ? raw.description.trim()
        : 'Local community plugin.',
    main: typeof raw?.main === 'string' && raw.main.trim() ? raw.main.trim() : undefined,
    css: typeof raw?.css === 'string' && raw.css.trim() ? raw.css.trim() : undefined,
    minAppVersion:
      typeof raw?.minAppVersion === 'string' && raw.minAppVersion.trim()
        ? raw.minAppVersion.trim()
        : undefined,
  };
}

function parseJsMetadataHeader(code: string, fallbackName: string): Partial<PluginManifest> {
  const result: Partial<PluginManifest> = {};
  const headerSlice = code.slice(0, 4096);
  const metaRegex = /^\s*(?:\/\/|\*)\s*@([a-zA-Z]+)\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(headerSlice)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2].trim();
    if (!val) continue;
    if (key === 'id') result.id = val;
    if (key === 'name') result.name = val;
    if (key === 'version') result.version = val;
    if (key === 'author') result.author = val;
    if (key === 'description') result.description = val;
  }
  if (!result.name) {
    result.name = fallbackName;
  }
  if (!result.id) {
    result.id = sanitizeSlug(result.name, sanitizeSlug(fallbackName));
  }
  return result;
}

function sanitizePluginCss(cssString: string): string {
  return String(cssString || '')
    .replace(/<\/?style[^>]*>/gi, '')
    .replace(/<\/?script[^>]*>/gi, '')
    .replace(/expression\s*\(/gi, '/* blocked */(')
    .replace(/(javascript|vbscript)\s*:/gi, 'blocked:');
}

function applyPluginStyleElement(pluginId: string, cssString: string): void {
  if (typeof document === 'undefined') return;
  const sanitized = sanitizePluginCss(cssString);
  const safeId = sanitizeSlug(pluginId, 'plugin');
  const domId = `notenotes-plugin-css-${safeId}`;
  let styleEl = document.getElementById(domId) as HTMLStyleElement | null;
  if (!sanitized.trim()) {
    if (styleEl) styleEl.remove();
    activeCssMap.delete(pluginId);
    return;
  }
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = domId;
    styleEl.setAttribute('data-notenotes-plugin-css', pluginId);
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = sanitized;
  activeCssMap.set(pluginId, sanitized);
}

function removePluginStyleElement(pluginId: string): void {
  activeCssMap.delete(pluginId);
  if (typeof document === 'undefined') return;
  const safeId = sanitizeSlug(pluginId, 'plugin');
  const domId = `notenotes-plugin-css-${safeId}`;
  document.getElementById(domId)?.remove();
  document
    .querySelectorAll(`style[data-notenotes-plugin-css]`)
    .forEach(node => {
      if (node.getAttribute('data-notenotes-plugin-css') === pluginId) {
        node.remove();
      }
    });
}

function stripAllPluginStyles(): void {
  activeCssMap.clear();
  if (typeof document === 'undefined') return;
  document.querySelectorAll('style[data-notenotes-plugin-css]').forEach(el => el.remove());
}

function readStoredEnabledFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PLUGINS_ENABLED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeStoredEnabledFlag(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PLUGINS_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage failures
  }
}

function readStoredPlugins(): InstalledPluginRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(INSTALLED_PLUGINS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is InstalledPluginRecord => Boolean(item && typeof item === 'object' && item.id))
      .map(item => ({
        ...item,
        manifest: normalizeManifest(item.manifest, item.id),
        enabled: Boolean(item.enabled),
        source: item.source === 'electron-dir' ? 'electron-dir' : 'local-file',
      }));
  } catch {
    return [];
  }
}

function writeStoredPlugins(list: InstalledPluginRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(INSTALLED_PLUGINS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

function setPluginLastError(pluginId: string, errorMessage: string | null): void {
  let changed = false;
  installedPlugins = installedPlugins.map(p => {
    if (p.id !== pluginId) return p;
    if ((p.lastError || null) === errorMessage) return p;
    changed = true;
    return { ...p, lastError: errorMessage };
  });
  if (changed) {
    writeStoredPlugins(installedPlugins);
    emitChange();
  }
}

function clearHooksForPlugin(pluginId: string): void {
  for (const [key, item] of slashCommandsMap.entries()) {
    if (item.pluginId === pluginId) slashCommandsMap.delete(key);
  }
  for (const [key, item] of editorActionsMap.entries()) {
    if (item.pluginId === pluginId) editorActionsMap.delete(key);
  }
  for (const [key, item] of noteTransformersMap.entries()) {
    if (item.pluginId === pluginId) noteTransformersMap.delete(key);
  }
  removePluginStyleElement(pluginId);
}

function createScopedPluginApi(pluginId: string): NoteNotesPluginAPI {
  return {
    registerSlashCommand: opts => {
      if (!opts || typeof opts !== 'object') return;
      const cleanTrigger = String(opts.trigger || '')
        .trim()
        .replace(/^\/+/, '')
        .replace(/\s+/g, '-');
      const label = String(opts.label || '').trim();
      if (!cleanTrigger || !label) return;
      if (typeof opts.insertText !== 'string' && typeof opts.insertText !== 'function') return;

      const key = `${pluginId}:${cleanTrigger.toLowerCase()}`;
      slashCommandsMap.set(key, {
        key,
        pluginId,
        trigger: cleanTrigger,
        label,
        icon: typeof opts.icon === 'string' && opts.icon.trim() ? opts.icon.trim().slice(0, 6) : 'PLG',
        description:
          typeof opts.description === 'string' && opts.description.trim()
            ? opts.description.trim()
            : `Plugin command /${cleanTrigger}`,
        insertText: opts.insertText,
      });
    },
    registerEditorAction: opts => {
      if (!opts || typeof opts !== 'object') return;
      const cleanId = sanitizeSlug(opts.id || opts.label || '', '');
      const label = String(opts.label || '').trim();
      if (!cleanId || !label || typeof opts.run !== 'function') return;

      const key = `${pluginId}:${cleanId}`;
      editorActionsMap.set(key, {
        key,
        pluginId,
        id: cleanId,
        label,
        shortcut: typeof opts.shortcut === 'string' && opts.shortcut.trim() ? opts.shortcut.trim() : undefined,
        run: opts.run,
      });
    },
    registerNoteTransformer: opts => {
      if (!opts || typeof opts !== 'object') return;
      const cleanId = sanitizeSlug(opts.id || opts.label || '', '');
      const label = String(opts.label || '').trim();
      if (!cleanId || !label || typeof opts.transformMarkdown !== 'function') return;

      const key = `${pluginId}:${cleanId}`;
      noteTransformersMap.set(key, {
        key,
        pluginId,
        id: cleanId,
        label,
        transformMarkdown: opts.transformMarkdown,
      });
    },
    registerCustomCSS: (targetPluginIdOrCss: string, maybeCssString?: string) => {
      const css =
        typeof maybeCssString === 'string'
          ? maybeCssString
          : typeof targetPluginIdOrCss === 'string'
          ? targetPluginIdOrCss
          : '';
      // Scoped strictly to the owning pluginId so plugins cannot clobber other plugins' styles
      applyPluginStyleElement(pluginId, css);
    },
    showNotice: (message: string) => {
      if (typeof message === 'string' && message.trim() && noticeHandler) {
        noticeHandler(message.trim(), 'info');
      }
    },
  };
}

function normalizePluginSourceForSandbox(rawCode: string): string {
  // Allow light ESM-style exports alongside CommonJS module.exports / global onLoad
  return rawCode
    .replace(/^\s*export\s+default\s+/gm, 'module.exports = ')
    .replace(/^\s*export\s+(async\s+)?function\s+/gm, '$1function ')
    .replace(/^\s*export\s+(const|let|var)\s+/gm, '$1 ');
}

function evaluateSandboxedPluginCode(pluginId: string, rawCode: string): NoteNotesPluginHooks {
  const transformed = normalizePluginSourceForSandbox(rawCode);
  const moduleObj: { exports: unknown } = { exports: {} };

  const scopedConsole = {
    log: (...args: unknown[]) => console.info(`[Plugin:${pluginId}]`, ...args),
    info: (...args: unknown[]) => console.info(`[Plugin:${pluginId}]`, ...args),
    warn: (...args: unknown[]) => console.warn(`[Plugin:${pluginId}]`, ...args),
    error: (...args: unknown[]) => console.error(`[Plugin:${pluginId}]`, ...args),
  };

  const runnerBody = `
    "use strict";
    ${transformed}
    if (module && module.exports && (typeof module.exports === 'object' || typeof module.exports === 'function')) {
      if (typeof module.exports === 'function') {
        return { onLoad: module.exports };
      }
      if (typeof module.exports.onLoad === 'function' || typeof module.exports.onUnload === 'function' || module.exports.manifest) {
        return module.exports;
      }
    }
    return {
      onLoad: typeof onLoad === 'function' ? onLoad : undefined,
      onUnload: typeof onUnload === 'function' ? onUnload : undefined,
      manifest: typeof manifest === 'object' && manifest ? manifest : undefined
    };
  `;

  // Shadow sensitive browser/storage/network globals inside the plugin function scope
  const factory = new Function(
    'module',
    'exports',
    'console',
    'window',
    'document',
    'globalThis',
    'self',
    'top',
    'parent',
    'frames',
    'indexedDB',
    'localStorage',
    'sessionStorage',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'navigator',
    'eval',
    'Function',
    runnerBody
  );

  const exported = factory(
    moduleObj,
    moduleObj.exports,
    scopedConsole,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  );

  if (exported && typeof exported === 'object') {
    return exported as NoteNotesPluginHooks;
  }
  return {};
}

async function unloadSinglePlugin(pluginId: string): Promise<void> {
  const loaded = loadedInstances.get(pluginId);
  loadedInstances.delete(pluginId);
  if (loaded?.hooks?.onUnload) {
    try {
      await Promise.resolve(loaded.hooks.onUnload());
    } catch (err) {
      console.warn(`[Plugin:${pluginId}] onUnload error:`, err);
    }
  }
  clearHooksForPlugin(pluginId);
}

async function loadSinglePlugin(record: InstalledPluginRecord): Promise<void> {
  await unloadSinglePlugin(record.id);
  if (!communityPluginsEnabled || !record.enabled) {
    return;
  }

  try {
    if (record.css && record.css.trim()) {
      applyPluginStyleElement(record.id, record.css);
    }

    let hooks: NoteNotesPluginHooks = {};
    if (record.code && record.code.trim()) {
      hooks = evaluateSandboxedPluginCode(record.id, record.code);
    }

    const api = createScopedPluginApi(record.id);
    if (typeof hooks.onLoad === 'function') {
      await Promise.resolve(hooks.onLoad(api));
    }

    loadedInstances.set(record.id, { recordId: record.id, hooks });
    setPluginLastError(record.id, null);
    emitChange();
  } catch (err) {
    clearHooksForPlugin(record.id);
    loadedInstances.delete(record.id);
    const msg = err instanceof Error ? err.message : String(err || 'Plugin failed to load.');
    setPluginLastError(record.id, msg);
    if (noticeHandler) {
      noticeHandler(`Plugin "${record.manifest.name}" failed: ${msg}`, 'info');
    }
  }
}

async function reconcileAllPlugins(): Promise<void> {
  if (!communityPluginsEnabled) {
    const loadedIds = Array.from(loadedInstances.keys());
    for (const id of loadedIds) {
      await unloadSinglePlugin(id);
    }
    slashCommandsMap.clear();
    editorActionsMap.clear();
    noteTransformersMap.clear();
    stripAllPluginStyles();
    emitChange();
    return;
  }

  // Unload plugins that were removed or disabled
  const activeIdSet = new Set(installedPlugins.filter(p => p.enabled).map(p => p.id));
  for (const loadedId of Array.from(loadedInstances.keys())) {
    if (!activeIdSet.has(loadedId)) {
      await unloadSinglePlugin(loadedId);
    }
  }

  // Load enabled plugins
  for (const record of installedPlugins) {
    if (record.enabled) {
      await loadSinglePlugin(record);
    }
  }
  emitChange();
}

function freezeNoteSnapshot(note: Note | null): Note | null {
  if (!note) return null;
  try {
    return Object.freeze({
      ...note,
      tags: Object.freeze([...(note.tags || [])]) as string[],
    });
  } catch {
    return null;
  }
}

export const pluginManager = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  getSnapshot(): PluginRuntimeSnapshot {
    return cachedSnapshot;
  },

  setNoticeHandler(handler: NoticeHandler | null): void {
    noticeHandler = handler;
  },

  async initialize(): Promise<void> {
    if (initialized) return;
    initialized = true;

    communityPluginsEnabled = readStoredEnabledFlag();
    installedPlugins = readStoredPlugins();
    rebuildSnapshot();

    // Load Electron userData/plugins directory metadata without executing plugins if Safe Mode is active
    const bridge = getElectronDesktopBridge();
    if (bridge?.isElectron && bridge.getPluginsDirectory) {
      try {
        const dirRes = await bridge.getPluginsDirectory();
        if (dirRes?.path) {
          desktopPluginsDir = dirRes.path;
        }
      } catch {
        // Ignore directory lookup error
      }
    }

    if (bridge?.isElectron && bridge.listLocalPlugins) {
      await this.syncDesktopPluginsDirectory(false);
    }

    if (communityPluginsEnabled) {
      await reconcileAllPlugins();
    } else {
      emitChange();
    }
  },

  async setCommunityPluginsEnabled(enabled: boolean): Promise<void> {
    const next = Boolean(enabled);
    communityPluginsEnabled = next;
    writeStoredEnabledFlag(next);
    await reconcileAllPlugins();
    if (noticeHandler) {
      noticeHandler(
        next
          ? 'Community Plugins enabled. Enabled extensions are now active.'
          : 'Safe Mode active — all community plugins unloaded.',
        next ? 'success' : 'info'
      );
    }
  },

  async togglePluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
    const target = installedPlugins.find(p => p.id === pluginId);
    if (!target) return;

    installedPlugins = installedPlugins.map(p =>
      p.id === pluginId
        ? { ...p, enabled: Boolean(enabled), updatedAt: Date.now(), lastError: enabled ? null : p.lastError }
        : p
    );
    writeStoredPlugins(installedPlugins);

    if (communityPluginsEnabled) {
      const updated = installedPlugins.find(p => p.id === pluginId);
      if (updated?.enabled) {
        await loadSinglePlugin(updated);
      } else {
        await unloadSinglePlugin(pluginId);
        emitChange();
      }
    } else {
      emitChange();
    }
  },

  async installFromFiles(files: FileList | File[]): Promise<{ installed: InstalledPluginRecord[]; errors: string[] }> {
    const list = Array.from(files || []);
    const installed: InstalledPluginRecord[] = [];
    const errors: string[] = [];
    if (list.length === 0) return { installed, errors };

    const readText = async (file: File): Promise<string> => {
      if (file.size > MAX_PLUGIN_FILE_BYTES) {
        throw new Error(`"${file.name}" exceeds 1 MB plugin file size limit.`);
      }
      return file.text();
    };

    const jsonFiles = list.filter(f => f.name.toLowerCase().endsWith('.json'));
    const jsFiles = list.filter(
      f => f.name.toLowerCase().endsWith('.js') || f.name.toLowerCase().endsWith('.mjs')
    );
    const cssFiles = list.filter(f => f.name.toLowerCase().endsWith('.css'));

    // Handle multi-file bundle: manifest.json + main.js + optional styles.css selected together
    const manifestJsonFile = jsonFiles.find(f => f.name.toLowerCase() === 'manifest.json');
    if (manifestJsonFile && (jsFiles.length > 0 || cssFiles.length > 0)) {
      try {
        const manifestObj = JSON.parse(await readText(manifestJsonFile)) as Partial<PluginManifest> & {
          code?: string;
        };
        const mainName = typeof manifestObj.main === 'string' ? manifestObj.main.toLowerCase() : 'main.js';
        const matchedJs = jsFiles.find(f => f.name.toLowerCase() === mainName) || jsFiles[0];
        const cssName =
          typeof manifestObj.css === 'string' && manifestObj.css.toLowerCase().endsWith('.css')
            ? manifestObj.css.toLowerCase()
            : 'styles.css';
        const matchedCss = cssFiles.find(f => f.name.toLowerCase() === cssName) || cssFiles[0];

        const code = matchedJs ? await readText(matchedJs) : typeof manifestObj.code === 'string' ? manifestObj.code : undefined;
        const css = matchedCss
          ? await readText(matchedCss)
          : typeof manifestObj.css === 'string' && !manifestObj.css.endsWith('.css')
          ? manifestObj.css
          : undefined;

        const manifest = normalizeManifest(manifestObj, manifestObj.id || manifestObj.name || 'local-plugin');
        const record = await this.upsertInstalledPlugin({
          id: manifest.id,
          manifest,
          code,
          css,
          source: 'local-file',
          enabled: true,
        });
        installed.push(record);
        return { installed, errors };
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'Failed to parse plugin manifest bundle.');
        return { installed, errors };
      }
    }

    // Handle standalone .json plugin/theme manifests
    for (const file of jsonFiles) {
      try {
        const parsed = JSON.parse(await readText(file)) as Partial<PluginManifest> & {
          manifest?: Partial<PluginManifest>;
          code?: string;
          css?: string;
        };
        const baseName = file.name.replace(/\.json$/i, '');
        const rawManifest = parsed.manifest && typeof parsed.manifest === 'object' ? parsed.manifest : parsed;
        const manifest = normalizeManifest(rawManifest, baseName);
        const code = typeof parsed.code === 'string' ? parsed.code : undefined;
        const css = typeof parsed.css === 'string' ? parsed.css : undefined;
        if (!code && !css) {
          throw new Error(`"${file.name}" has neither plugin JS code nor CSS theme rules.`);
        }
        const record = await this.upsertInstalledPlugin({
          id: manifest.id,
          manifest,
          code,
          css,
          source: 'local-file',
          enabled: true,
        });
        installed.push(record);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `Failed to install "${file.name}".`);
      }
    }

    // Handle standalone .js plugins
    for (const file of jsFiles) {
      try {
        const code = await readText(file);
        const baseName = file.name.replace(/\.(m?js)$/i, '');
        const meta = parseJsMetadataHeader(code, baseName);
        const manifest = normalizeManifest(meta, baseName);
        const record = await this.upsertInstalledPlugin({
          id: manifest.id,
          manifest,
          code,
          source: 'local-file',
          enabled: true,
        });
        installed.push(record);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `Failed to install "${file.name}".`);
      }
    }

    if (installed.length === 0 && errors.length === 0) {
      errors.push('Select a valid .js plugin script or .json plugin manifest.');
    }
    return { installed, errors };
  },

  async upsertInstalledPlugin(input: {
    id: string;
    manifest: PluginManifest;
    code?: string;
    css?: string;
    source: 'local-file' | 'electron-dir';
    folderName?: string;
    enabled?: boolean;
  }): Promise<InstalledPluginRecord> {
    const now = Date.now();
    const existing = installedPlugins.find(p => p.id === input.id);
    const nextRecord: InstalledPluginRecord = {
      id: input.id,
      manifest: input.manifest,
      code: input.code,
      css: input.css,
      source: input.source,
      folderName: input.folderName,
      enabled: existing ? existing.enabled : input.enabled ?? true,
      installedAt: existing ? existing.installedAt : now,
      updatedAt: now,
      lastError: null,
    };

    installedPlugins = existing
      ? installedPlugins.map(p => (p.id === input.id ? nextRecord : p))
      : [...installedPlugins, nextRecord];
    writeStoredPlugins(installedPlugins);

    if (communityPluginsEnabled && nextRecord.enabled) {
      await loadSinglePlugin(nextRecord);
    } else {
      emitChange();
    }
    return nextRecord;
  },

  async uninstallPlugin(pluginId: string): Promise<void> {
    const target = installedPlugins.find(p => p.id === pluginId);
    await unloadSinglePlugin(pluginId);
    installedPlugins = installedPlugins.filter(p => p.id !== pluginId);
    writeStoredPlugins(installedPlugins);

    if (target?.source === 'electron-dir' && target.folderName) {
      const bridge = getElectronDesktopBridge();
      if (bridge?.removeLocalPluginDir) {
        await bridge.removeLocalPluginDir(target.folderName).catch(() => {});
      }
    }
    emitChange();
  },

  async syncDesktopPluginsDirectory(reconcile = true): Promise<number> {
    const bridge = getElectronDesktopBridge();
    if (!bridge?.isElectron || !bridge.listLocalPlugins) return 0;

    try {
      if (bridge.getPluginsDirectory) {
        const dirInfo = await bridge.getPluginsDirectory();
        if (dirInfo?.path) desktopPluginsDir = dirInfo.path;
      }
      const packages: ElectronLocalPluginPackage[] = await bridge.listLocalPlugins();
      const existingById = new Map(installedPlugins.map(p => [p.id, p]));
      const foundIds = new Set<string>();

      for (const pkg of packages) {
        const fallbackId = sanitizeSlug(pkg.folderName, 'desktop-plugin');
        const manifest = normalizeManifest(pkg.manifest, fallbackId);
        foundIds.add(manifest.id);
        const prev = existingById.get(manifest.id);
        const now = Date.now();
        existingById.set(manifest.id, {
          id: manifest.id,
          manifest,
          code: pkg.code,
          css: pkg.css,
          source: 'electron-dir',
          folderName: pkg.folderName,
          enabled: prev ? prev.enabled : false, // New drop-in plugins start disabled until toggled on
          installedAt: prev ? prev.installedAt : now,
          updatedAt: now,
          lastError: prev?.lastError || null,
        });
      }

      // Remove stale electron-dir entries that no longer exist on disk
      installedPlugins = Array.from(existingById.values()).filter(
        p => p.source !== 'electron-dir' || foundIds.has(p.id)
      );
      writeStoredPlugins(installedPlugins);

      if (reconcile && communityPluginsEnabled) {
        await reconcileAllPlugins();
      } else {
        emitChange();
      }
      return packages.length;
    } catch {
      return 0;
    }
  },

  executeSlashCommand(key: string): { ok: boolean; text?: string; error?: string } {
    if (!communityPluginsEnabled) {
      return { ok: false, error: 'Community Plugins are disabled.' };
    }
    const item = slashCommandsMap.get(key);
    if (!item) {
      return { ok: false, error: 'Plugin slash command not found.' };
    }
    try {
      const raw = typeof item.insertText === 'function' ? item.insertText() : item.insertText;
      const text = typeof raw === 'string' ? raw : String(raw ?? '');
      return { ok: true, text };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Slash command threw an error.';
      setPluginLastError(item.pluginId, msg);
      if (noticeHandler) noticeHandler(`Plugin error (${item.label}): ${msg}`, 'info');
      return { ok: false, error: msg };
    }
  },

  async executeEditorAction(
    key: string,
    activeNote: Note | null
  ): Promise<{ ok: boolean; patch?: { content?: string; title?: string }; error?: string }> {
    if (!communityPluginsEnabled) {
      return { ok: false, error: 'Community Plugins are disabled.' };
    }
    const action = editorActionsMap.get(key);
    if (!action) {
      return { ok: false, error: 'Plugin editor action not found.' };
    }
    try {
      const snapshot = freezeNoteSnapshot(activeNote);
      const result = await Promise.resolve(action.run(snapshot));
      if (typeof result === 'string') {
        return { ok: true, patch: { content: result } };
      }
      if (result && typeof result === 'object') {
        const resObj = result as { content?: unknown; title?: unknown };
        const patch: { content?: string; title?: string } = {};
        if (typeof resObj.content === 'string') patch.content = resObj.content;
        if (typeof resObj.title === 'string') patch.title = resObj.title;
        return {
          ok: true,
          patch: Object.keys(patch).length > 0 ? patch : undefined,
        };
      }
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Editor action threw an error.';
      setPluginLastError(action.pluginId, msg);
      if (noticeHandler) noticeHandler(`Plugin error (${action.label}): ${msg}`, 'info');
      return { ok: false, error: msg };
    }
  },

  async executeNoteTransformer(
    key: string,
    markdown: string
  ): Promise<{ ok: boolean; markdown?: string; label?: string; error?: string }> {
    if (!communityPluginsEnabled) {
      return { ok: false, error: 'Community Plugins are disabled.' };
    }
    const transformer = noteTransformersMap.get(key);
    if (!transformer) {
      return { ok: false, error: 'Plugin transformer not found.' };
    }
    try {
      const output = await Promise.resolve(transformer.transformMarkdown(String(markdown ?? '')));
      if (typeof output !== 'string') {
        throw new Error('transformMarkdown() must return a string.');
      }
      return { ok: true, markdown: output, label: transformer.label };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Note transformer threw an error.';
      setPluginLastError(transformer.pluginId, msg);
      if (noticeHandler) noticeHandler(`Plugin error (${transformer.label}): ${msg}`, 'info');
      return { ok: false, error: msg };
    }
  },
};

export function usePluginRuntime(): PluginRuntimeSnapshot {
  return useSyncExternalStore(
    pluginManager.subscribe,
    pluginManager.getSnapshot,
    pluginManager.getSnapshot
  );
}
