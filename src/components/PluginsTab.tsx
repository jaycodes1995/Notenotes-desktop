import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Puzzle,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import { getElectronDesktopBridge } from '../services/desktopTraySettings';
import { pluginManager, usePluginRuntime } from '../services/plugins/pluginManager';
import { ToggleSwitch } from './ToggleSwitch';

export const PluginsTab: React.FC = () => {
  const runtime = usePluginRuntime();
  const [search, setSearch] = useState('');
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [isReloadingDir, setIsReloadingDir] = useState(false);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const electronBridge = getElectronDesktopBridge();
  const isDesktop = Boolean(electronBridge?.isElectron);

  const enabledCount = useMemo(
    () => runtime.plugins.filter(p => p.enabled).length,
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

  const totalActiveHooks =
    runtime.slashCommands.length +
    runtime.editorActions.length +
    runtime.noteTransformers.length +
    runtime.activeCssPluginIds.length;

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
          : `Installed ${names}. Enable Community Plugins above to run it.`,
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

  return (
    <div className="space-y-5">
      {/* Hidden local plugin file picker */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".js,.mjs,.json,.css"
        onChange={e => {
          void handleInstallFiles(e.target.files);
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Master Community Plugins Safe Mode Control */}
      <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-white text-sm flex items-center gap-2">
              <Shield
                size={15}
                className={runtime.communityPluginsEnabled ? 'text-emerald-400' : 'text-amber-400'}
              />
              <span>
                {runtime.communityPluginsEnabled
                  ? 'Community Plugins Enabled'
                  : 'Safe Mode Active (Community Plugins Off)'}
              </span>
            </div>
            <p className="text-zinc-400 leading-relaxed">
              {runtime.communityPluginsEnabled
                ? 'Enabled plugins run inside a scoped sandbox with try/catch error isolation. Core sync, themes, and Quick Note remain unaffected.'
                : 'Community plugins are turned off by default on fresh installs. Enable them only if you trust the local plugins you install.'}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {!runtime.communityPluginsEnabled && (
              <button
                type="button"
                onClick={() => void pluginManager.setCommunityPluginsEnabled(true)}
                className="px-3.5 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-semibold transition whitespace-nowrap shrink-0"
              >
                Enable Community Plugins
              </button>
            )}
            <ToggleSwitch
              checked={runtime.communityPluginsEnabled}
              onChange={next => void pluginManager.setCommunityPluginsEnabled(next)}
              ariaLabel="Toggle Community Plugins Safe Mode"
            />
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
            <span className="font-mono text-zinc-500 truncate max-w-md" title={runtime.desktopPluginsDir}>
              Folder: {runtime.desktopPluginsDir}
            </span>
          )}
        </div>
      </div>

      {/* Actions & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3.5 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
          >
            <Upload size={13} />
            Install Local Plugin (.js / .json)
          </button>

          {isDesktop && (
            <>
              <button
                type="button"
                onClick={() => void handleOpenPluginsFolder()}
                className="px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
              >
                <FolderOpen size={13} className="text-cyan-400" />
                Open plugins/ Folder
              </button>
              <button
                type="button"
                disabled={isReloadingDir}
                onClick={() => void handleReloadDesktopDir()}
                className="px-3 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
              >
                <RefreshCw size={13} className={isReloadingDir ? 'animate-spin text-cyan-400' : ''} />
                Reload Folder
              </button>
            </>
          )}
        </div>

        {runtime.plugins.length > 0 && (
          <div className="relative w-full sm:w-60">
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

      {/* Installed Plugins List */}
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
                Install a local <code className="text-zinc-300">.js</code> script or{' '}
                <code className="text-zinc-300">.json</code> theme manifest
                {isDesktop ? ' (or drop a plugin folder into userData/plugins/)' : ''} to add slash
                commands, editor actions, markdown transformers, or custom CSS.
              </p>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition"
            >
              <Upload size={13} className="text-cyan-400" />
              Install Local Plugin (.js / .json)
            </button>
          </div>
        ) : filteredPlugins.length === 0 ? (
          <div className="p-6 text-center text-zinc-500">No installed plugins match "{search}".</div>
        ) : (
          filteredPlugins.map(plugin => {
            const isConfirming = confirmUninstallId === plugin.id;
            const sourceLabel =
              plugin.source === 'electron-dir' ? 'Desktop plugins/ folder' : 'Local file';

            return (
              <div
                key={plugin.id}
                className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-zinc-900/40 transition"
              >
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="text-sm font-semibold text-white truncate">
                    {plugin.manifest.name}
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
                      <span className="break-words">Sandbox caught error: {plugin.lastError}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3 shrink-0 self-end sm:self-center">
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

      {/* Plugin Authoring Quick Reference */}
      <details className="bg-zinc-950/40 border border-zinc-800/80 rounded-xl p-3.5 text-[11px] text-zinc-400">
        <summary className="cursor-pointer font-medium text-zinc-300 hover:text-white">
          Plugin API &amp; Manifest Format Reference
        </summary>
        <div className="mt-2.5 space-y-2 leading-relaxed">
          <p>
            Plugins receive <code className="text-cyan-300">onLoad(api)</code> with{' '}
            <code className="text-zinc-200">registerSlashCommand</code>,{' '}
            <code className="text-zinc-200">registerEditorAction</code>,{' '}
            <code className="text-zinc-200">registerNoteTransformer</code>, and{' '}
            <code className="text-zinc-200">registerCustomCSS</code>. Theme manifests can also be a
            single <code className="text-zinc-200">.json</code> file with{' '}
            <code className="text-zinc-200">name</code>,{' '}
            <code className="text-zinc-200">version</code>,{' '}
            <code className="text-zinc-200">author</code>, and{' '}
            <code className="text-zinc-200">css</code>.
          </p>
          <pre className="bg-zinc-900 border border-zinc-800 rounded-lg p-2.5 font-mono text-[10px] text-zinc-300 overflow-x-auto">{`// @id quick-callout
// @name Quick Tip Callout
// @version 1.0.0
// @author Community
// @description Adds /tip slash command and uppercase title action
module.exports = {
  onLoad(api) {
    api.registerSlashCommand({
      trigger: 'tip',
      label: 'Tip Callout',
      icon: 'TIP',
      insertText: '> [!TIP]\\n> Write your tip here.\\n'
    });
    api.registerNoteTransformer({
      id: 'strip-trailing-spaces',
      label: 'Trim Trailing Spaces',
      transformMarkdown: (md) => md.replace(/[ \\t]+$/gm, '')
    });
  }
};`}</pre>
        </div>
      </details>
    </div>
  );
};
