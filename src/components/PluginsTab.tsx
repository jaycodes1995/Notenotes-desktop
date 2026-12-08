import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Puzzle,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { getElectronDesktopBridge } from '../services/desktopTraySettings';
import { pluginManager, usePluginRuntime } from '../services/plugins/pluginManager';
import {
  compareSemver,
  fetchCommunityRegistry,
  hasPluginUpdate,
  installOrUpdateRegistryPlugin,
} from '../services/plugins/pluginRegistry';
import { CommunityRegistryPlugin } from '../types/plugin';
import { ToggleSwitch } from './ToggleSwitch';

type PluginsSubTab = 'installed' | 'browse';

const REGISTRY_CATEGORIES = ['All', 'Editor', 'Themes', 'Productivity', 'Export'] as const;

const MANIFEST_TEMPLATE = `{
  "id": "my-notenotes-plugin",
  "name": "My NoteNotes Plugin",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "Adds helpful slash commands and preview enhancements.",
  "minAppVersion": "1.0.0"
}`;

const MAIN_JS_STARTER = `module.exports = {
  onload(api) {
    api.registerSlashCommand({
      command: "hello",
      label: "Insert Greeting",
      description: "Insert greeting with active vault name",
      onExecute: () => \`Hello from \${api.vault.getActiveProfileName()}!\\n\`
    });
  },
  onunload() {}
};`;

function formatFetchedAge(fetchedAt: number | null): string {
  if (!fetchedAt) return 'Not loaded yet';
  const diffSec = Math.max(0, Math.round((Date.now() - fetchedAt) / 1000));
  if (diffSec < 60) return 'Updated just now';
  const diffMin = Math.round(diffSec / 60);
  return `Updated ${diffMin}m ago`;
}

export const PluginsTab: React.FC = () => {
  const runtime = usePluginRuntime();
  const [subTab, setSubTab] = useState<PluginsSubTab>('installed');
  const [search, setSearch] = useState('');
  const [browseSearch, setBrowseSearch] = useState('');
  const [browseCategory, setBrowseCategory] = useState<(typeof REGISTRY_CATEGORIES)[number]>('All');
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [isReloadingDir, setIsReloadingDir] = useState(false);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);

  // Registry state
  const [registryEntries, setRegistryEntries] = useState<CommunityRegistryPlugin[]>([]);
  const [registryFetchedAt, setRegistryFetchedAt] = useState<number | null>(null);
  const [registryWarning, setRegistryWarning] = useState<string | null>(null);
  const [isLoadingRegistry, setIsLoadingRegistry] = useState(false);
  const [hasLoadedRegistryOnce, setHasLoadedRegistryOnce] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState<'manifest' | 'main' | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const electronBridge = getElectronDesktopBridge();
  const isDesktop = Boolean(electronBridge?.isElectron);

  const enabledCount = useMemo(
    () => runtime.plugins.filter(p => p.enabled).length,
    [runtime.plugins]
  );

  const installedById = useMemo(
    () => new Map(runtime.plugins.map(p => [p.id, p])),
    [runtime.plugins]
  );

  const filteredPlugins = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return runtime.plugins;
    return runtime.plugins.filter(
      p =>
        p.manifest.name.toLowerCase().includes(q) ||
        p.manifest.author.toLowerCase().includes(q) ||
        p.manifest.description.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q)
    );
  }, [runtime.plugins, search]);

  const filteredRegistryEntries = useMemo(() => {
    const q = browseSearch.trim().toLowerCase();
    return registryEntries.filter(entry => {
      if (browseCategory !== 'All' && entry.category.toLowerCase() !== browseCategory.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.author.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        entry.id.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q)
      );
    });
  }, [registryEntries, browseSearch, browseCategory]);

  const totalActiveHooks =
    runtime.slashCommands.length +
    runtime.editorActions.length +
    runtime.noteTransformers.length +
    runtime.markdownPostProcessors.length +
    runtime.activeCssPluginIds.length;

  const loadRegistry = useCallback(async (forceRefresh = false): Promise<CommunityRegistryPlugin[]> => {
    setIsLoadingRegistry(true);
    setRegistryWarning(null);
    try {
      const result = await fetchCommunityRegistry({ forceRefresh });
      setRegistryEntries(result.entries);
      setRegistryFetchedAt(result.fetchedAt);
      setRegistryWarning(result.warning || null);
      setHasLoadedRegistryOnce(true);
      return result.entries;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch community plugin registry.';
      setRegistryWarning(msg);
      setHasLoadedRegistryOnce(true);
      return [];
    } finally {
      setIsLoadingRegistry(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'browse' && !hasLoadedRegistryOnce && !isLoadingRegistry) {
      void loadRegistry(false);
    }
  }, [subTab, hasLoadedRegistryOnce, isLoadingRegistry, loadRegistry]);

  const handleInstallFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setStatusBanner(null);
    const { installed, errors } = await pluginManager.installFromFiles(files);
    if (errors.length > 0) {
      setStatusBanner({ tone: 'error', text: errors[0] });
      return;
    }
    if (installed.length > 0) {
      const names = installed.map(p => p.manifest.name).join(', ');
      setStatusBanner({
        tone: 'success',
        text: runtime.communityPluginsEnabled
          ? `Installed and loaded ${names}.`
          : `Installed ${names}. Turn off Safe Mode or enable Community Plugins above to run it.`,
      });
    }
  };

  const handleOpenPluginsFolder = async () => {
    if (!electronBridge?.openPluginsDirectory) return;
    const res = await electronBridge.openPluginsDirectory();
    if (!res.ok && res.error) {
      setStatusBanner({ tone: 'error', text: res.error });
    }
  };

  const handleReloadDesktopDir = async () => {
    setIsReloadingDir(true);
    setStatusBanner(null);
    try {
      const count = await pluginManager.syncDesktopPluginsDirectory(true);
      setStatusBanner({
        tone: 'info',
        text: `Scanned desktop plugins folder (${count} plugin${count === 1 ? '' : 's'} found).`,
      });
    } finally {
      setIsReloadingDir(false);
    }
  };

  const handleCheckUpdates = async () => {
    setIsCheckingUpdates(true);
    setStatusBanner(null);
    try {
      const entries = await loadRegistry(true);
      const updateCount = runtime.plugins.filter(p => Boolean(hasPluginUpdate(p, entries))).length;
      setStatusBanner({
        tone: updateCount > 0 ? 'info' : 'success',
        text:
          updateCount > 0
            ? `${updateCount} plugin update${updateCount === 1 ? '' : 's'} available from the GitHub registry.`
            : 'All installed plugins are up to date.',
      });
    } finally {
      setIsCheckingUpdates(false);
    }
  };

  const handleInstallOrUpdateFromRegistry = async (
    entry: CommunityRegistryPlugin,
    isUpdate: boolean
  ) => {
    setInstallingId(entry.id);
    setStatusBanner(null);
    try {
      const installed = await installOrUpdateRegistryPlugin(entry);
      setStatusBanner({
        tone: 'success',
        text: `${isUpdate ? 'Updated' : 'Installed'} "${installed.manifest.name}" v${installed.manifest.version}.${
          !runtime.communityPluginsEnabled
            ? ' Enable Community Plugins above to activate it.'
            : ''
        }`,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : `Failed to ${isUpdate ? 'update' : 'install'} ${entry.name}.`,
      });
    } finally {
      setInstallingId(null);
    }
  };

  const handleCopySnippet = async (kind: 'manifest' | 'main', content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedSnippet(kind);
      window.setTimeout(() => {
        setCopiedSnippet(prev => (prev === kind ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="space-y-5">
      {/* Hidden local plugin file picker (.zip / .js + manifest.json / .css) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".zip,.js,.mjs,.json,.css"
        onChange={e => {
          void handleInstallFiles(e.target.files);
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Master Community Plugins Toggle & Safe Mode Quick Switch */}
      <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-white text-sm flex items-center gap-2">
              {runtime.communityPluginsEnabled ? (
                <Shield size={15} className="text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert size={15} className="text-amber-400 shrink-0" />
              )}
              <span>
                {runtime.communityPluginsEnabled
                  ? 'Community Plugins Enabled'
                  : 'Safe Mode Active (All Plugins Disabled)'}
              </span>
            </div>
            <p className="text-zinc-400 leading-relaxed">
              Community plugins execute local JavaScript inside a sandbox with error isolation. Keep Safe Mode on unless you trust the plugins you install.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800">
              <span className="text-[11px] font-medium text-zinc-300 whitespace-nowrap">
                Enable Community Plugins
              </span>
              <ToggleSwitch
                checked={runtime.communityPluginsEnabled}
                onChange={next => void pluginManager.setCommunityPluginsEnabled(next)}
                ariaLabel="Enable Community Plugins"
              />
            </div>

            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800">
              <span className="text-[11px] font-medium text-amber-300 whitespace-nowrap">
                Safe Mode (Disable All)
              </span>
              <ToggleSwitch
                checked={!runtime.communityPluginsEnabled}
                onChange={nextSafeMode =>
                  void pluginManager.setCommunityPluginsEnabled(!nextSafeMode)
                }
                ariaLabel="Safe Mode Disable All Plugins"
              />
            </div>
          </div>
        </div>

        <div className="pt-2.5 border-t border-zinc-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 tabular-nums">
          <div className="flex items-center gap-2">
            <span>{runtime.plugins.length} installed</span>
            <span aria-hidden="true">·</span>
            <span>{enabledCount} enabled</span>
            {runtime.communityPluginsEnabled && (
              <>
                <span aria-hidden="true">·</span>
                <span>{totalActiveHooks} active hooks</span>
              </>
            )}
          </div>
          {isDesktop && runtime.desktopPluginsDir && (
            <span
              className="font-mono text-zinc-500 truncate max-w-md"
              title={runtime.desktopPluginsDir}
            >
              Folder: {runtime.desktopPluginsDir}
            </span>
          )}
        </div>
      </div>

      {/* Sub-tabs: Installed | Browse Community Plugins */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center p-1 bg-zinc-950 border border-zinc-800 rounded-xl">
          <button
            type="button"
            onClick={() => setSubTab('installed')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
              subTab === 'installed'
                ? 'bg-cyan-600 text-white font-semibold'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <Puzzle size={13} />
            <span>Installed</span>
            <span className="tabular-nums opacity-80">({runtime.plugins.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('browse')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
              subTab === 'browse'
                ? 'bg-cyan-600 text-white font-semibold'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            <Globe size={13} />
            <span>Browse Community Plugins</span>
            {registryEntries.length > 0 && (
              <span className="tabular-nums opacity-80">({registryEntries.length})</span>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
          >
            <Upload size={13} className="text-cyan-400" />
            Install Local (.zip / .js + manifest.json)
          </button>

          {isDesktop && (
            <button
              type="button"
              onClick={() => void handleOpenPluginsFolder()}
              className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
            >
              <FolderOpen size={13} className="text-cyan-400" />
              Open Plugins Folder
            </button>
          )}
        </div>
      </div>

      {statusBanner && (
        <div
          role="status"
          className={`px-3.5 py-2.5 rounded-lg text-xs border flex items-center gap-2 ${
            statusBanner.tone === 'error'
              ? 'bg-red-500/10 border-red-500/30 text-red-300'
              : statusBanner.tone === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-200'
          }`}
        >
          {statusBanner.tone === 'error' ? (
            <AlertTriangle size={14} className="shrink-0" />
          ) : (
            <CheckCircle2 size={14} className="shrink-0" />
          )}
          <span>{statusBanner.text}</span>
        </div>
      )}

      {/* SUB-TAB 1: INSTALLED PLUGINS */}
      {subTab === 'installed' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isCheckingUpdates}
                onClick={() => void handleCheckUpdates()}
                className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
              >
                <RefreshCw size={12} className={isCheckingUpdates ? 'animate-spin text-cyan-400' : ''} />
                Check for Updates
              </button>

              {isDesktop && (
                <button
                  type="button"
                  disabled={isReloadingDir}
                  onClick={() => void handleReloadDesktopDir()}
                  className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
                >
                  <RefreshCw size={12} className={isReloadingDir ? 'animate-spin text-cyan-400' : ''} />
                  Reload Folder
                </button>
              )}
            </div>

            {runtime.plugins.length > 0 && (
              <div className="relative w-full sm:w-64">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="Filter installed plugins..."
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
                />
              </div>
            )}
          </div>

          <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl divide-y divide-zinc-800/80 overflow-hidden">
            <div className="px-4 py-2.5 bg-zinc-900/70 flex items-center justify-between text-[11px] font-semibold text-zinc-400">
              <span>Installed Plugins</span>
              <span className="tabular-nums">{filteredPlugins.length}</span>
            </div>

            {runtime.plugins.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <Puzzle size={24} className="mx-auto text-zinc-600" />
                <div className="space-y-1 max-w-md mx-auto">
                  <div className="text-sm font-medium text-zinc-200">No community plugins installed</div>
                  <p className="text-zinc-500 leading-relaxed">
                    Browse the GitHub Community Registry for 1-click installs or install a local{' '}
                    <code className="text-zinc-300">.zip</code> /{' '}
                    <code className="text-zinc-300">.js + manifest.json</code> package.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSubTab('browse')}
                    className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap"
                  >
                    <Globe size={13} />
                    Browse Community Plugins
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap"
                  >
                    <Upload size={13} className="text-cyan-400" />
                    Install Local Package
                  </button>
                </div>
              </div>
            ) : filteredPlugins.length === 0 ? (
              <div className="p-6 text-center text-zinc-500">
                No installed plugins match "{search}".
              </div>
            ) : (
              filteredPlugins.map(plugin => {
                const isConfirming = confirmUninstallId === plugin.id;
                const availableUpdate = hasPluginUpdate(plugin, registryEntries);
                const isUpdatingThis = installingId === plugin.id;
                const sourceLabel =
                  plugin.source === 'github-registry'
                    ? 'GitHub Registry'
                    : plugin.source === 'electron-dir'
                    ? 'Desktop plugins/ folder'
                    : 'Local package';

                return (
                  <div
                    key={plugin.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-zinc-900/40 transition"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white truncate">
                          {plugin.manifest.name}
                        </span>
                        {plugin.registryRepo && (
                          <a
                            href={`https://github.com/${plugin.registryRepo}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-zinc-500 hover:text-cyan-400 inline-flex items-center gap-1 text-[11px]"
                            title="Open repository on GitHub"
                          >
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400 tabular-nums">
                        <span className="font-mono">v{plugin.manifest.version}</span>
                        <span aria-hidden="true">·</span>
                        <span>by {plugin.manifest.author}</span>
                        <span aria-hidden="true">·</span>
                        <span>{sourceLabel}</span>
                        {!runtime.communityPluginsEnabled && plugin.enabled && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-400">Paused by Safe Mode</span>
                          </>
                        )}
                      </div>

                      <p className="text-xs text-zinc-300 leading-relaxed">
                        {plugin.manifest.description}
                      </p>

                      {plugin.lastError && (
                        <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-[11px] flex items-start gap-1.5">
                          <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                          <span className="break-words">
                            Auto-disabled on error: {plugin.lastError}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0 self-end sm:self-center">
                      {availableUpdate && (
                        <button
                          type="button"
                          disabled={isUpdatingThis}
                          onClick={() => void handleInstallOrUpdateFromRegistry(availableUpdate, true)}
                          className="px-2.5 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition whitespace-nowrap shrink-0"
                        >
                          <ArrowUpCircle size={12} />
                          {isUpdatingThis ? 'Updating...' : `Update v${availableUpdate.version}`}
                        </button>
                      )}

                      <ToggleSwitch
                        checked={plugin.enabled}
                        onChange={next => void pluginManager.togglePluginEnabled(plugin.id, next)}
                        ariaLabel={`Enable ${plugin.manifest.name}`}
                      />

                      {isConfirming ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmUninstallId(null);
                              void pluginManager.uninstallPlugin(plugin.id);
                            }}
                            className="px-2.5 py-1 bg-red-600 hover:bg-red-500 text-white rounded-lg text-[11px] font-medium transition whitespace-nowrap"
                          >
                            Uninstall
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmUninstallId(null)}
                            className="px-2 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg text-[11px] transition"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmUninstallId(plugin.id)}
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-red-500/10 transition"
                          title={`Uninstall ${plugin.manifest.name}`}
                          aria-label={`Uninstall ${plugin.manifest.name}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Active Extension Hooks Overview */}
          {runtime.communityPluginsEnabled && totalActiveHooks > 0 && (
            <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-2.5">
              <div className="font-semibold text-white text-xs">Active Plugin Hooks</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] text-zinc-300">
                {runtime.slashCommands.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-zinc-500 font-medium">
                      Slash Commands ({runtime.slashCommands.length})
                    </div>
                    <div className="space-y-0.5 font-mono text-zinc-300">
                      {runtime.slashCommands.map(cmd => (
                        <div key={cmd.key} className="truncate">
                          /{cmd.trigger} — {cmd.label}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {runtime.editorActions.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-zinc-500 font-medium">
                      Editor Actions ({runtime.editorActions.length})
                    </div>
                    <div className="space-y-0.5 text-zinc-300">
                      {runtime.editorActions.map(action => (
                        <div key={action.key} className="truncate">
                          {action.label}
                          {action.shortcut ? ` (${action.shortcut})` : ''}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {runtime.noteTransformers.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-zinc-500 font-medium">
                      Note Transformers ({runtime.noteTransformers.length})
                    </div>
                    <div className="space-y-0.5 text-zinc-300">
                      {runtime.noteTransformers.map(t => (
                        <div key={t.key} className="truncate">
                          {t.label}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {runtime.markdownPostProcessors.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-zinc-500 font-medium">
                      Preview Post-Processors ({runtime.markdownPostProcessors.length})
                    </div>
                    <div className="space-y-0.5 font-mono text-zinc-300">
                      {runtime.markdownPostProcessors.map(p => (
                        <div key={p.key} className="truncate">
                          {p.pluginId}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {runtime.activeCssPluginIds.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-zinc-500 font-medium">
                      Custom CSS Themes ({runtime.activeCssPluginIds.length})
                    </div>
                    <div className="space-y-0.5 font-mono text-zinc-300">
                      {runtime.activeCssPluginIds.map(id => (
                        <div key={id} className="truncate">
                          {id}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: BROWSE COMMUNITY PLUGINS (ZERO-SERVER GITHUB REGISTRY) */}
      {subTab === 'browse' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-0 sm:max-w-xs">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={browseSearch}
                onChange={e => setBrowseSearch(e.target.value)}
                placeholder="Search GitHub community plugins..."
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {REGISTRY_CATEGORIES.map(category => {
                const active = browseCategory === category;
                return (
                  <button
                    key={category}
                    type="button"
                    onClick={() => setBrowseCategory(category)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-cyan-600 text-white'
                        : 'bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {category}
                  </button>
                );
              })}

              <button
                type="button"
                disabled={isLoadingRegistry}
                onClick={() => void loadRegistry(true)}
                className="px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
              >
                <RefreshCw size={11} className={isLoadingRegistry ? 'animate-spin text-cyan-400' : ''} />
                Refresh
              </button>
            </div>
          </div>

          {registryWarning && (
            <div className="px-3.5 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] flex items-center gap-2">
              <AlertTriangle size={13} className="shrink-0" />
              <span>{registryWarning}</span>
            </div>
          )}

          <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl divide-y divide-zinc-800/80 overflow-hidden">
            <div className="px-4 py-2.5 bg-zinc-900/70 flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
              <span className="font-semibold">GitHub Web Registry</span>
              <span>
                {filteredRegistryEntries.length} plugin{filteredRegistryEntries.length === 1 ? '' : 's'}
                {registryFetchedAt ? ` · ${formatFetchedAge(registryFetchedAt)}` : ''}
              </span>
            </div>

            {isLoadingRegistry && registryEntries.length === 0 ? (
              <div className="p-8 text-center text-zinc-400 flex flex-col items-center gap-2">
                <RefreshCw size={18} className="animate-spin text-cyan-400" />
                <span>Querying curated registry &amp; GitHub topic:notenotes-plugin...</span>
              </div>
            ) : filteredRegistryEntries.length === 0 ? (
              <div className="p-8 text-center space-y-2 max-w-md mx-auto">
                <Globe size={22} className="mx-auto text-zinc-600" />
                <div className="text-sm font-medium text-zinc-200">
                  {registryEntries.length === 0
                    ? 'No community plugins published to GitHub yet'
                    : 'No matching plugins found'}
                </div>
                <p className="text-zinc-500 leading-relaxed">
                  {registryEntries.length === 0
                    ? 'Public GitHub repositories tagged with topic "notenotes-plugin" and a root manifest.json appear here automatically. You can also test plugins locally right now using Install Local (.zip / .js).'
                    : 'Try clearing your search or switching category filters.'}
                </p>
              </div>
            ) : (
              filteredRegistryEntries.map(entry => {
                const installedMatch = installedById.get(entry.id);
                const hasUpdate = installedMatch
                  ? compareSemver(entry.version, installedMatch.manifest.version) > 0
                  : false;
                const isBusy = installingId === entry.id;

                return (
                  <div
                    key={entry.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-zinc-900/40 transition"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white truncate">
                          {entry.name}
                        </span>
                        {entry.htmlUrl && (
                          <a
                            href={entry.htmlUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-zinc-500 hover:text-cyan-400 inline-flex items-center gap-1 text-[11px]"
                            title="View repository on GitHub"
                          >
                            <ExternalLink size={11} />
                          </a>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400 tabular-nums">
                        <span className="font-mono">v{entry.version}</span>
                        <span aria-hidden="true">·</span>
                        <span>by {entry.author}</span>
                        <span aria-hidden="true">·</span>
                        <span>{entry.category}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1">
                          <Star size={11} className="text-amber-400" />
                          {entry.stars}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{entry.source === 'curated' ? 'Curated' : 'GitHub Topic'}</span>
                      </div>

                      <p className="text-xs text-zinc-300 leading-relaxed">{entry.description}</p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      {installedMatch && !hasUpdate ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleInstallOrUpdateFromRegistry(entry, false)}
                          className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-emerald-300 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
                          title="Reinstall latest files from GitHub"
                        >
                          <Check size={13} />
                          {isBusy ? 'Reinstalling...' : 'Installed'}
                        </button>
                      ) : hasUpdate ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleInstallOrUpdateFromRegistry(entry, true)}
                          className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
                        >
                          <ArrowUpCircle size={13} />
                          {isBusy ? 'Updating...' : `Update to v${entry.version}`}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleInstallOrUpdateFromRegistry(entry, false)}
                          className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
                        >
                          <Download size={13} />
                          {isBusy ? 'Installing...' : 'Install'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Collapsible Plugin Developer Guide */}
      <details className="bg-zinc-950/40 border border-zinc-800/80 rounded-xl p-4 text-[11px] text-zinc-400">
        <summary className="cursor-pointer font-medium text-zinc-200 hover:text-white inline-flex items-center gap-2">
          <BookOpen size={14} className="text-cyan-400 shrink-0" />
          <span>Plugin Developer Guide (manifest.json &amp; onload API)</span>
        </summary>

        <div className="mt-3 space-y-3 leading-relaxed">
          <p>
            Publish any public GitHub repository containing a root{' '}
            <code className="text-zinc-200">manifest.json</code> and{' '}
            <code className="text-zinc-200">main.js</code> (plus optional{' '}
            <code className="text-zinc-200">styles.css</code>), and tag the repository with topic{' '}
            <code className="text-cyan-300">notenotes-plugin</code> to appear in the browser above.
          </p>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-zinc-300">manifest.json</span>
                <button
                  type="button"
                  onClick={() => void handleCopySnippet('manifest', MANIFEST_TEMPLATE)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] transition whitespace-nowrap"
                >
                  {copiedSnippet === 'manifest' ? <Check size={11} /> : <Copy size={11} />}
                  {copiedSnippet === 'manifest' ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <pre className="bg-zinc-900 border border-zinc-800 rounded-lg p-2.5 font-mono text-[10px] text-zinc-300 overflow-x-auto">
                {MANIFEST_TEMPLATE}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-zinc-300">main.js</span>
                <button
                  type="button"
                  onClick={() => void handleCopySnippet('main', MAIN_JS_STARTER)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] transition whitespace-nowrap"
                >
                  {copiedSnippet === 'main' ? <Check size={11} /> : <Copy size={11} />}
                  {copiedSnippet === 'main' ? 'Copied' : 'Copy JS'}
                </button>
              </div>
              <pre className="bg-zinc-900 border border-zinc-800 rounded-lg p-2.5 font-mono text-[10px] text-zinc-300 overflow-x-auto">
                {MAIN_JS_STARTER}
              </pre>
            </div>
          </div>

          <p className="text-zinc-500">
            Supported <code className="text-zinc-300">api</code> hooks:{' '}
            <code className="text-zinc-300">registerSlashCommand</code>,{' '}
            <code className="text-zinc-300">registerEditorAction</code>,{' '}
            <code className="text-zinc-300">registerMarkdownPostProcessor</code>,{' '}
            <code className="text-zinc-300">registerNoteTransformer</code>,{' '}
            <code className="text-zinc-300">registerCustomCSS</code>,{' '}
            <code className="text-zinc-300">showNotice</code>, and{' '}
            <code className="text-zinc-300">vault</code> (
            <code className="text-zinc-300">getActiveProfileName</code>,{' '}
            <code className="text-zinc-300">getActiveNote</code>,{' '}
            <code className="text-zinc-300">appendToActiveNote</code>,{' '}
            <code className="text-zinc-300">createNote</code>).
          </p>
        </div>
      </details>
    </div>
  );
};
