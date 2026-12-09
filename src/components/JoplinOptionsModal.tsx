import React, { useState, useEffect } from 'react';
import {
  X,
  Sliders,
  Keyboard,
  RotateCcw,
  Search,
  AlertTriangle,
  Eraser,
  Sparkles,
  Plus,
  Trash2,
  CopyCheck,
  RefreshCw,
  Download,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Monitor,
  Zap,
  Cloud,
  Archive,
  ChevronDown,
  ChevronUp,
  Pencil,
  Puzzle,
} from 'lucide-react';
import {
  AvailableAppUpdate,
  checkForUpdates,
  getConfiguredGithubRepo,
  getCurrentAppVersion,
  isAutoUpdateCheckEnabled,
  isElectronEnvironment,
  setAutoUpdateCheckEnabled,
  setConfiguredGithubRepo,
} from '../lib/updater';
import {
  AppThemePreset,
  CloudDirectoryImportSummary,
  CustomHotstring,
  DriveBackupStatus,
  EditorFontFamily,
  EditorPreferences,
  EditorWidthMode,
  HotstringMap,
  Note,
  NoteSortBy,
  NoteSortOrder,
  OptionsModalTab,
  ShortcutActionId,
  ShortcutCategory,
  ShortcutMap,
  SyncConfig,
  SyncProgress,
  VaultProfile,
} from '../types/note';
import {
  DEFAULT_CUSTOM_HOTSTRINGS,
  DEFAULT_EDITOR_PREFS,
  SHORTCUT_DEFINITIONS,
  getDefaultHotstringMap,
  getDefaultShortcutMap,
  normalizeComboFromEvent,
} from '../services/shortcuts';
import { ToggleSwitch } from './ToggleSwitch';
import {
  DEFAULT_QUICK_NOTE_SHORTCUT,
  QUICK_NOTE_SHORTCUT_PRESETS,
  TrayBehaviorSettings,
  formatElectronAcceleratorFromEvent,
  getElectronDesktopBridge,
  getTrayBehaviorSettings,
  saveTrayBehaviorSettings,
} from '../services/desktopTraySettings';
import { DriveBrowseFile } from '../services/sync/adapters/googleDriveAdapter';
import {
  ImportAppsOptions,
  ImportSourceApp,
  MultiAppImportResult,
} from '../services/import/multiAppImporter';
import { SyncSettingsModal } from './SyncSettingsModal';
import { ImportAppsModal } from './ImportAppsModal';
import { PluginsTab } from './PluginsTab';
import { useLowPerformanceMode } from '../services/performanceMode';

interface JoplinOptionsModalProps {
  isOpen: boolean;
  initialTab?: OptionsModalTab;
  onTabChange?: (tab: OptionsModalTab) => void;
  onClose: () => void;
  editorPrefs: EditorPreferences;
  onUpdateEditorPrefs: (next: EditorPreferences) => void;
  shortcuts: ShortcutMap;
  onUpdateShortcuts: (next: ShortcutMap) => void;
  hotstrings: HotstringMap;
  onUpdateHotstrings: (next: HotstringMap) => void;
  customHotstrings: CustomHotstring[];
  onUpdateCustomHotstrings: (next: CustomHotstring[]) => void;
  onCleanDuplicatesNow?: () => Promise<{ removedCount: number; trashedCount: number; deletedCount: number }>;
  startupUpdate?: AvailableAppUpdate | null;
  onOpenQuickNote?: () => void;
  // Unified Sync & Import Props
  activeProfile?: VaultProfile;
  syncConfig?: SyncConfig;
  onUpdateSyncConfig?: (config: SyncConfig) => void;
  onTriggerSync?: () => void;
  onBackupToGoogleDrive?: (tokenOverride?: string) => Promise<{ backedUpCount: number; failedCount: number }>;
  driveBackupStatus?: DriveBackupStatus;
  onScanGoogleDrive?: (folderId?: string, folderName?: string) => Promise<number>;
  onImportCloudDirectory?: (
    provider: 'gdrive' | 'onedrive' | 'dropbox',
    folderRef?: string,
    folderName?: string,
    tokenOverride?: string,
    destinationNotebook?: string
  ) => Promise<CloudDirectoryImportSummary>;
  onImportSpecificDriveFiles?: (
    files: DriveBrowseFile[],
    notebookName?: string,
    tokenOverride?: string
  ) => Promise<CloudDirectoryImportSummary>;
  notebooks?: string[];
  isSyncing?: boolean;
  syncProgress?: SyncProgress;
  onUpdateSyncProgress?: (progress: SyncProgress) => void;
  notes?: Note[];
  onImportNotes?: (importedNotes: Note[]) => Promise<{ importedCount: number; updatedCount: number } | void> | void;
  onCreateDatedSnapshot?: (tokenOverride?: string) => Promise<{ snapshotFolderName: string; backedUpCount: number; failedCount: number }>;
  syncPaused?: boolean;
  onToggleSyncPaused?: () => void;
  driveSessionExpired?: boolean;
  onReconnectGoogleDrive?: () => Promise<void>;
  nextAutoSyncAt?: number | null;
  onImportFiles?: (
    files: FileList | File[] | any[],
    sourceApp: ImportSourceApp,
    rootNotebook?: string,
    options?: ImportAppsOptions
  ) => Promise<MultiAppImportResult>;
}

export const JoplinOptionsModal: React.FC<JoplinOptionsModalProps> = ({
  isOpen,
  initialTab = 'options',
  onTabChange,
  onClose,
  editorPrefs,
  onUpdateEditorPrefs,
  shortcuts,
  onUpdateShortcuts,
  hotstrings,
  onUpdateHotstrings,
  customHotstrings,
  onUpdateCustomHotstrings,
  onCleanDuplicatesNow,
  startupUpdate = null,
  onOpenQuickNote,
  activeProfile,
  syncConfig,
  onUpdateSyncConfig,
  onTriggerSync,
  onBackupToGoogleDrive,
  driveBackupStatus,
  onScanGoogleDrive,
  onImportCloudDirectory,
  onImportSpecificDriveFiles,
  notebooks = [],
  isSyncing = false,
  syncProgress = { active: false, phase: 'idle', stage: '', current: 0, total: 0, percentage: 0, message: '' },
  onUpdateSyncProgress,
  notes = [],
  onImportNotes,
  onCreateDatedSnapshot,
  syncPaused = false,
  onToggleSyncPaused,
  driveSessionExpired = false,
  onReconnectGoogleDrive,
  nextAutoSyncAt = null,
  onImportFiles,
}) => {
  const [lowPerformanceMode, setLowPerformanceMode] = useLowPerformanceMode();
  const [tab, setTab] = useState<OptionsModalTab>(initialTab);
  const [categoryFilter, setCategoryFilter] = useState<'all' | ShortcutCategory | 'custom'>('all');
  const [search, setSearch] = useState('');
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [isCleaningDups, setIsCleaningDups] = useState(false);
  const [cleanResultMsg, setCleanResultMsg] = useState<string | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isDownloadingUpdate, setIsDownloadingUpdate] = useState(false);
  const [updateDownloadPercent, setUpdateDownloadPercent] = useState<number | null>(null);
  const [isUpdateDownloaded, setIsUpdateDownloaded] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<AvailableAppUpdate | null>(startupUpdate);
  const [githubRepoInput, setGithubRepoInput] = useState<string>(() => getConfiguredGithubRepo());
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(() => isAutoUpdateCheckEnabled());
  const [trayBehavior, setTrayBehavior] = useState<TrayBehaviorSettings>(() => getTrayBehaviorSettings());
  const [autoStartAtLogin, setAutoStartAtLogin] = useState<boolean>(false);
  const [isUpdatingAutoStart, setIsUpdatingAutoStart] = useState<boolean>(false);
  const [recordingQuickNoteHotkey, setRecordingQuickNoteHotkey] = useState(false);
  const [quickNoteHotkeyFeedback, setQuickNoteHotkeyFeedback] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [updateStatusMsg, setUpdateStatusMsg] = useState<{
    tone: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  const electronBridge = getElectronDesktopBridge();
  const isDesktopApp = isElectronEnvironment() && Boolean(electronBridge?.setAutoStart);

  useEffect(() => {
    if (startupUpdate) {
      setPendingUpdate(startupUpdate);
    }
  }, [startupUpdate]);

  // New / edit custom snippet form state
  const [isSnippetBuilderOpen, setIsSnippetBuilderOpen] = useState(false);
  const [editingSnippetId, setEditingSnippetId] = useState<string | null>(null);
  const [newTrigger, setNewTrigger] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newReplacement, setNewReplacement] = useState('');

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setConflictMsg(null);
      setRecordingQuickNoteHotkey(false);
      setQuickNoteHotkeyFeedback(null);
      setTrayBehavior(getTrayBehaviorSettings());
    } else {
      setRecordingQuickNoteHotkey(false);
      setIsSnippetBuilderOpen(false);
      setEditingSnippetId(null);
      setNewTrigger('');
      setNewDescription('');
      setNewReplacement('');
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    let active = true;
    const bridge = getElectronDesktopBridge();
    if (!isOpen || !isElectronEnvironment() || !bridge?.getAutoStart) {
      return () => {
        active = false;
      };
    }
    bridge
      .getAutoStart()
      .then(res => {
        if (active && typeof res?.enabled === 'boolean') {
          setAutoStartAtLogin(res.enabled);
        }
      })
      .catch(() => {
        // Keep safe default (false) if bridge call fails
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  const handleToggleAutoStart = async (next: boolean) => {
    const bridge = getElectronDesktopBridge();
    if (!isElectronEnvironment() || !bridge?.setAutoStart) return;
    const prev = autoStartAtLogin;
    setAutoStartAtLogin(next);
    setIsUpdatingAutoStart(true);
    try {
      const res = await bridge.setAutoStart(next);
      if (typeof res?.enabled === 'boolean') {
        setAutoStartAtLogin(res.enabled);
      }
    } catch {
      setAutoStartAtLogin(prev);
    } finally {
      setIsUpdatingAutoStart(false);
    }
  };

  const applyTrayBehavior = async (next: TrayBehaviorSettings, showSuccessFeedback = false) => {
    setTrayBehavior(next);
    setQuickNoteHotkeyFeedback(null);
    const res = await saveTrayBehaviorSettings(next);
    if (!res.ok && res.error) {
      setQuickNoteHotkeyFeedback({ tone: 'error', text: res.error });
      return;
    }
    if (showSuccessFeedback && next.quickNoteShortcut) {
      setQuickNoteHotkeyFeedback({
        tone: 'success',
        text: `Shortcut "${next.quickNoteShortcut}" saved${next.quickNoteGlobalShortcut ? ' and registered' : ' (toggle off)'}.`,
      });
    }
  };

  useEffect(() => {
    if (!recordingQuickNoteHotkey) return;

    const handleQuickNoteCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecordingQuickNoteHotkey(false);
        return;
      }

      if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph', 'CapsLock'].includes(e.key)) {
        return;
      }

      const accelerator = formatElectronAcceleratorFromEvent(e);
      if (!accelerator) {
        setQuickNoteHotkeyFeedback({
          tone: 'info',
          text: 'Include Ctrl, Alt, or Shift for letter/number keys, or press a function/special key like F9 or Pause.',
        });
        return;
      }

      setRecordingQuickNoteHotkey(false);
      void applyTrayBehavior(
        {
          ...trayBehavior,
          quickNoteGlobalShortcut: true,
          quickNoteShortcut: accelerator,
        },
        true
      );
    };

    window.addEventListener('keydown', handleQuickNoteCapture, true);
    return () => window.removeEventListener('keydown', handleQuickNoteCapture, true);
  }, [recordingQuickNoteHotkey, trayBehavior]);

  useEffect(() => {
    if (!recordingId) return;

    const handleCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecordingId(null);
        return;
      }

      const combo = normalizeComboFromEvent(e);
      if (!combo) return;

      const conflict = SHORTCUT_DEFINITIONS.find(
        def => def.id !== recordingId && shortcuts[def.id]?.toLowerCase() === combo.toLowerCase()
      );
      if (conflict) {
        setConflictMsg(`"${combo}" was reassigned from "${conflict.label}".`);
        const next = { ...shortcuts, [conflict.id]: '', [recordingId]: combo };
        onUpdateShortcuts(next);
      } else {
        setConflictMsg(null);
        onUpdateShortcuts({ ...shortcuts, [recordingId]: combo });
      }
      setRecordingId(null);
    };

    window.addEventListener('keydown', handleCapture, true);
    return () => window.removeEventListener('keydown', handleCapture, true);
  }, [recordingId, shortcuts, onUpdateShortcuts]);

  useEffect(() => {
    if (!isOpen || recordingId || recordingQuickNoteHotkey) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, recordingId, recordingQuickNoteHotkey, onClose]);

  const handleSelectTab = (next: OptionsModalTab) => {
    setTab(next);
    onTabChange?.(next);
  };

  if (!isOpen) return null;

  const handleHotstringChange = (id: ShortcutActionId, rawVal: string) => {
    const val = rawVal.replace(/\s/g, '');
    if (val.length >= 2) {
      const actionConflict = SHORTCUT_DEFINITIONS.find(
        def => def.id !== id && (hotstrings[def.id] || '').trim() === val
      );
      const snippetConflict = customHotstrings.find(item => item.trigger.trim() === val);
      if (actionConflict) {
        setConflictMsg(`Hotstring "${val}" is already assigned to "${actionConflict.label}".`);
      } else if (snippetConflict) {
        setConflictMsg(`Hotstring "${val}" conflicts with custom snippet "${snippetConflict.trigger}".`);
      } else {
        setConflictMsg(null);
      }
    } else {
      setConflictMsg(null);
    }
    onUpdateHotstrings({ ...hotstrings, [id]: val });
  };

  const handleStartEditCustomHotstring = (item: CustomHotstring) => {
    setEditingSnippetId(item.id);
    setNewTrigger(item.trigger);
    setNewDescription(item.description || '');
    setNewReplacement(item.replacement);
    setIsSnippetBuilderOpen(true);
    setConflictMsg(null);
  };

  const handleCancelEditCustomHotstring = () => {
    setEditingSnippetId(null);
    setNewTrigger('');
    setNewDescription('');
    setNewReplacement('');
    setIsSnippetBuilderOpen(false);
    setConflictMsg(null);
  };

  const handleAddCustomHotstring = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTrigger = newTrigger.trim().replace(/\s/g, '');
    if (cleanTrigger.length < 2 || !newReplacement) return;

    const builtinConflict = SHORTCUT_DEFINITIONS.find(
      def => (hotstrings[def.id] || '').trim() === cleanTrigger
    );
    if (builtinConflict) {
      setConflictMsg(
        `Trigger "${cleanTrigger}" conflicts with built-in hotstring for "${builtinConflict.label}".`
      );
      return;
    }

    const duplicateCustom = customHotstrings.find(
      c => c.trigger.trim() === cleanTrigger && c.id !== editingSnippetId
    );
    if (duplicateCustom && editingSnippetId) {
      setConflictMsg(
        `Another custom hotstring already uses "${cleanTrigger}". Choose a unique trigger.`
      );
      return;
    }

    setConflictMsg(null);

    let next: CustomHotstring[];
    if (editingSnippetId) {
      next = customHotstrings.map(c =>
        c.id === editingSnippetId
          ? {
              ...c,
              trigger: cleanTrigger,
              replacement: newReplacement,
              description: newDescription.trim() || undefined,
            }
          : c
      );
    } else {
      const existingIdx = customHotstrings.findIndex(c => c.trigger.trim() === cleanTrigger);
      const entry: CustomHotstring = {
        id: existingIdx >= 0 ? customHotstrings[existingIdx].id : `hs_${Date.now()}`,
        trigger: cleanTrigger,
        replacement: newReplacement,
        description: newDescription.trim() || undefined,
      };
      next =
        existingIdx >= 0
          ? customHotstrings.map((c, idx) => (idx === existingIdx ? entry : c))
          : [...customHotstrings, entry];
    }

    onUpdateCustomHotstrings(next);
    setEditingSnippetId(null);
    setNewTrigger('');
    setNewDescription('');
    setNewReplacement('');
    setIsSnippetBuilderOpen(false);
  };

  const filteredShortcuts =
    categoryFilter === 'custom'
      ? []
      : SHORTCUT_DEFINITIONS.filter(def => {
          if (categoryFilter !== 'all' && def.category !== categoryFilter) return false;
          if (search.trim()) {
            const q = search.toLowerCase();
            return (
              def.label.toLowerCase().includes(q) ||
              def.description.toLowerCase().includes(q) ||
              (shortcuts[def.id] || '').toLowerCase().includes(q) ||
              (hotstrings[def.id] || '').toLowerCase().includes(q)
            );
          }
          return true;
        });

  const filteredCustomHotstrings =
    categoryFilter !== 'all' && categoryFilter !== 'custom'
      ? []
      : customHotstrings.filter(item => {
          if (!search.trim()) return true;
          const q = search.toLowerCase();
          return (
            item.trigger.toLowerCase().includes(q) ||
            (item.description || '').toLowerCase().includes(q) ||
            item.replacement.toLowerCase().includes(q)
          );
        });

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-5xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-bold text-white text-sm">
            <Sliders size={17} className="text-cyan-400" />
            <span>NoteNotes Preferences, Hotkeys &amp; Snippets</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white"
            aria-label="Close options"
          >
            <X size={18} />
          </button>
        </div>

        {/* Unified 4-Tab Top Pill-Tab Bar */}
        <div className="px-4 py-2.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-zinc-950/40">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-900/90 border border-zinc-800 rounded-xl">
            <button
              type="button"
              onClick={() => handleSelectTab('options')}
              className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition ${
                tab === 'options'
                  ? 'bg-sky-500 text-zinc-950 font-semibold shadow-sm'
                  : 'font-medium text-zinc-400 hover:text-white'
              }`}
            >
              <Sliders size={13} /> Note &amp; Editor Options
            </button>
            <button
              type="button"
              onClick={() => handleSelectTab('hotkeys')}
              className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition ${
                tab === 'hotkeys'
                  ? 'bg-sky-500 text-zinc-950 font-semibold shadow-sm'
                  : 'font-medium text-zinc-400 hover:text-white'
              }`}
            >
              <Keyboard size={13} /> Hotkeys &amp; Hotstrings ({SHORTCUT_DEFINITIONS.length + customHotstrings.length})
            </button>
            <button
              type="button"
              onClick={() => handleSelectTab('plugins')}
              className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
                tab === 'plugins'
                  ? 'bg-sky-500 text-zinc-950 font-semibold shadow-sm'
                  : 'font-medium text-zinc-400 hover:text-white'
              }`}
            >
              <Puzzle size={13} /> Plugins
            </button>
            <button
              type="button"
              onClick={() => handleSelectTab('sync')}
              className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
                tab === 'sync'
                  ? 'bg-sky-500 text-zinc-950 font-semibold shadow-sm'
                  : 'font-medium text-zinc-400 hover:text-white'
              }`}
            >
              <Cloud size={13} />
              <span>Sync &amp; Backup</span>
              {isSyncing ? (
                <RefreshCw size={11} className="animate-spin shrink-0" />
              ) : syncPaused ? (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => handleSelectTab('import')}
              className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
                tab === 'import'
                  ? 'bg-sky-500 text-zinc-950 font-semibold shadow-sm'
                  : 'font-medium text-zinc-400 hover:text-white'
              }`}
            >
              <Archive size={13} /> Import &amp; Export
            </button>
          </div>

          {tab === 'hotkeys' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onUpdateCustomHotstrings(DEFAULT_CUSTOM_HOTSTRINGS);
                  handleCancelEditCustomHotstring();
                }}
                className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg text-xs flex items-center gap-1.5 transition"
              >
                <RotateCcw size={12} /> Reset Default Snippets
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateShortcuts(getDefaultShortcutMap());
                  onUpdateHotstrings(getDefaultHotstringMap());
                  setConflictMsg(null);
                }}
                className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg text-xs flex items-center gap-1.5 transition"
              >
                <RotateCcw size={12} /> Reset All Defaults
              </button>
            </div>
          )}
          {tab === 'options' && (
            <button
              type="button"
              onClick={() => onUpdateEditorPrefs(DEFAULT_EDITOR_PREFS)}
              className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg text-xs flex items-center gap-1.5 transition"
            >
              <RotateCcw size={12} /> Reset Options
            </button>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 text-xs text-zinc-300 space-y-5">
          {tab === 'options' && (
            <div className="space-y-5">
              {/* Appearance, Theme Presets, Typography & Custom CSS */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-4">
                <div className="font-semibold text-white text-sm">Appearance, Typography & Custom CSS</div>

                {/* Theme Presets */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-zinc-200">App Theme Preset</div>
                      <div className="text-zinc-500">
                        CSS-variable palette saved per vault{activeProfile?.name ? ` (${activeProfile.name})` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(
                      [
                        {
                          id: 'dark',
                          label: 'NoteNotes Dark',
                          canvas: '#09090b',
                          surface: '#18181b',
                          border: '#27272a',
                          accent: '#22d3ee',
                          text: '#f4f4f5',
                        },
                        {
                          id: 'oled',
                          label: 'OLED Pure Black',
                          canvas: '#000000',
                          surface: '#0a0a0d',
                          border: '#27272a',
                          accent: '#22d3ee',
                          text: '#ffffff',
                        },
                        {
                          id: 'midnight',
                          label: 'Midnight Slate',
                          canvas: '#0b1120',
                          surface: '#111a2e',
                          border: '#1e293b',
                          accent: '#38bdf8',
                          text: '#f1f5f9',
                        },
                        {
                          id: 'light',
                          label: 'Soft Paper Light',
                          canvas: '#faf8f5',
                          surface: '#f2efe9',
                          border: '#dcd6ca',
                          accent: '#0e7490',
                          text: '#1c1917',
                        },
                      ] as {
                        id: AppThemePreset;
                        label: string;
                        canvas: string;
                        surface: string;
                        border: string;
                        accent: string;
                        text: string;
                      }[]
                    ).map(item => {
                      const active = (editorPrefs.theme || 'dark') === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onUpdateEditorPrefs({ ...editorPrefs, theme: item.id })}
                          className={`group flex flex-col gap-2 p-2.5 rounded-lg border text-left transition ${
                            active
                              ? 'border-cyan-500/70 bg-cyan-500/10 ring-1 ring-cyan-500/40'
                              : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700'
                          }`}
                        >
                          <div
                            className="w-full h-7 rounded border flex overflow-hidden shrink-0"
                            style={{ backgroundColor: item.canvas, borderColor: item.border }}
                          >
                            <div
                              className="w-5 h-full border-r flex flex-col justify-center gap-1 px-1"
                              style={{ backgroundColor: item.surface, borderColor: item.border }}
                            >
                              <span
                                className="block w-full h-1 rounded-full"
                                style={{ backgroundColor: item.accent }}
                              />
                              <span
                                className="block w-2/3 h-1 rounded-full opacity-40"
                                style={{ backgroundColor: item.text }}
                              />
                            </div>
                            <div className="flex-1 flex flex-col justify-center gap-1 px-1.5">
                              <span
                                className="block w-3/4 h-1 rounded-full opacity-75"
                                style={{ backgroundColor: item.text }}
                              />
                              <span
                                className="block w-1/2 h-1 rounded-full opacity-35"
                                style={{ backgroundColor: item.text }}
                              />
                            </div>
                          </div>
                          <span
                            className={`text-[11px] font-medium whitespace-nowrap truncate ${
                              active ? 'text-cyan-400' : 'text-zinc-300 group-hover:text-white'
                            }`}
                          >
                            {item.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Editor Font */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">Editor Font Family</div>
                    <div className="text-zinc-500">Use clean prose Sans-serif or technical Monospace in Edit mode</div>
                  </div>
                  <div className="inline-flex items-center p-1 bg-zinc-900 border border-zinc-800 rounded-lg shrink-0">
                    {(
                      [
                        { id: 'sans', label: 'Sans-serif' },
                        { id: 'mono', label: 'Monospace' },
                      ] as { id: EditorFontFamily; label: string }[]
                    ).map(item => {
                      const active = (editorPrefs.editorFont || 'sans') === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onUpdateEditorPrefs({ ...editorPrefs, editorFont: item.id })}
                          className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                            active ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Editor Width */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">Readable Line Width</div>
                    <div className="text-zinc-500">Center notes to 720px for comfortable reading or span full width</div>
                  </div>
                  <div className="inline-flex items-center p-1 bg-zinc-900 border border-zinc-800 rounded-lg shrink-0">
                    {(
                      [
                        { id: 'centered', label: 'Centered (720px)' },
                        { id: 'full', label: 'Full Width' },
                      ] as { id: EditorWidthMode; label: string }[]
                    ).map(item => {
                      const active = (editorPrefs.editorWidth || 'centered') === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onUpdateEditorPrefs({ ...editorPrefs, editorWidth: item.id })}
                          className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                            active ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Custom CSS */}
                <div className="space-y-1.5 pt-3 border-t border-zinc-800/70">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="notenotes-custom-css-input" className="font-medium text-zinc-200">
                      Live Custom CSS
                    </label>
                    {editorPrefs.customCss && (
                      <button
                        type="button"
                        onClick={() => onUpdateEditorPrefs({ ...editorPrefs, customCss: '' })}
                        className="text-[11px] text-zinc-400 hover:text-white transition"
                      >
                        Clear CSS
                      </button>
                    )}
                  </div>
                  <textarea
                    id="notenotes-custom-css-input"
                    rows={3}
                    value={editorPrefs.customCss || ''}
                    onChange={e => onUpdateEditorPrefs({ ...editorPrefs, customCss: e.target.value })}
                    placeholder="/* Optional CSS overrides applied live, e.g. .cm-nn-h1 { color: #38bdf8; } */"
                    className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 font-mono text-[11px] text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              {/* Editor Behavior */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-4">
                <div className="font-semibold text-white text-sm">Markdown Editor Preferences</div>

                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium text-zinc-200">Editor Font Size</div>
                    <div className="text-zinc-500">Adjust CodeMirror Markdown text size ({editorPrefs.fontSize}px)</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={12}
                      max={22}
                      value={editorPrefs.fontSize}
                      onChange={e => onUpdateEditorPrefs({ ...editorPrefs, fontSize: Number(e.target.value) })}
                      className="accent-cyan-500"
                    />
                    <span className="font-mono text-white w-10 text-right tabular-nums">{editorPrefs.fontSize}px</span>
                  </div>
                </div>

                {[
                  { key: 'showRichToolbar', title: 'Show Rich Markdown Toolbar', desc: 'Display formatting, math, Mermaid, table, and insert controls above the editor' },
                  { key: 'wordWrap', title: 'Soft Word Wrap', desc: 'Wrap long Markdown lines cleanly inside the editor viewport' },
                  { key: 'lineNumbers', title: 'Show Line Numbers', desc: 'Display line number gutter in the Markdown editor' },
                  { key: 'spellCheck', title: 'Browser Spellcheck', desc: 'Highlight spelling errors while writing Markdown notes' },
                ].map(item => {
                  const checked = Boolean(editorPrefs[item.key as keyof EditorPreferences]);
                  return (
                    <div key={item.key} className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                      <div>
                        <div className="font-medium text-zinc-200">{item.title}</div>
                        <div className="text-zinc-500">{item.desc}</div>
                      </div>
                      <ToggleSwitch
                        checked={checked}
                        onChange={next =>
                          onUpdateEditorPrefs({ ...editorPrefs, [item.key]: next })
                        }
                        ariaLabel={item.title}
                      />
                    </div>
                  );
                })}

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">
                      Low-Performance Mode (Lightweight Rendering)
                    </div>
                    <div className="text-zinc-500">
                      Disables backdrop blur, shadows, and UI animations, hides note card snippets, and pauses live Inspector stats while typing
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={lowPerformanceMode}
                    onChange={setLowPerformanceMode}
                    ariaLabel="Low-Performance Mode (Lightweight Rendering)"
                  />
                </div>
              </div>

              {/* Desktop & Window Behavior (System Tray & Quick Note Mini Window) */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-white text-sm flex items-center gap-2">
                      <Monitor size={15} className="text-cyan-400" />
                      <span>Desktop &amp; Window Behavior</span>
                    </div>
                    <div className="text-zinc-500 mt-0.5">
                      Control Windows system tray background behavior and the always-on-top Quick-Note capture window.
                    </div>
                  </div>
                  {onOpenQuickNote && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenQuickNote();
                        onClose();
                      }}
                      className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-amber-300 rounded-lg text-xs font-medium flex items-center gap-1.5 transition shrink-0"
                    >
                      <Zap size={13} />
                      Open Quick Note
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">
                      Minimize to System Tray when closed / idle
                    </div>
                    <div className="text-zinc-500">
                      Keep NoteNotes running in the Windows notification area so background sync and instant launch stay ready
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={trayBehavior.minimizeToTray}
                    onChange={next => {
                      void applyTrayBehavior({
                        ...trayBehavior,
                        minimizeToTray: next,
                      });
                    }}
                    ariaLabel="Minimize to System Tray when closed / idle"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200 flex items-center gap-2">
                      <span>Launch NoteNotes when Windows starts</span>
                      {!isDesktopApp && (
                        <span className="text-[11px] font-normal text-zinc-500">(Desktop app only)</span>
                      )}
                    </div>
                    <div className="text-zinc-500">
                      Starts minimized in the Windows System Tray so Quick Note (Alt+Q) is ready immediately.
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={autoStartAtLogin}
                    disabled={!isDesktopApp || isUpdatingAutoStart}
                    onChange={next => {
                      void handleToggleAutoStart(next);
                    }}
                    ariaLabel="Launch NoteNotes when Windows starts"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">
                      Launch Quick-Note Mini Window on Global Shortcut
                    </div>
                    <div className="text-zinc-500">
                      Open a compact always-on-top capture window from anywhere to jot notes or timestamps into any folder
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={trayBehavior.quickNoteGlobalShortcut}
                    onChange={next => {
                      void applyTrayBehavior({
                        ...trayBehavior,
                        quickNoteGlobalShortcut: next,
                      });
                    }}
                    ariaLabel="Launch Quick-Note Mini Window on Global Shortcut"
                  />
                </div>

                {/* Quick-Note Global Shortcut Custom Key Combo Recorder */}
                <div className="pt-3 border-t border-zinc-800/70 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-zinc-200 flex items-center gap-2">
                        <span>Quick-Note Global Shortcut</span>
                        <kbd className="px-2 py-0.5 rounded bg-zinc-900 border border-cyan-500/40 text-cyan-300 font-mono text-[11px]">
                          {trayBehavior.quickNoteShortcut || 'None'}
                        </kbd>
                      </div>
                      <div className="text-zinc-500 mt-0.5">
                        Record a single key (e.g. F9, Pause) or multi-key combo (e.g. Alt+Q, CommandOrControl+Shift+Space).
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setQuickNoteHotkeyFeedback(null);
                          setRecordingQuickNoteHotkey(prev => !prev);
                        }}
                        className={`px-3 py-1.5 rounded-lg font-medium text-xs transition flex items-center gap-1.5 border ${
                          recordingQuickNoteHotkey
                            ? 'bg-amber-500/20 border-amber-500/60 text-amber-200 animate-pulse'
                            : 'bg-cyan-600 hover:bg-cyan-500 border-cyan-500/40 text-white'
                        }`}
                      >
                        <Keyboard size={13} />
                        {recordingQuickNoteHotkey
                          ? 'Press your key combo now... (Esc to cancel)'
                          : 'Record Shortcut'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setRecordingQuickNoteHotkey(false);
                          void applyTrayBehavior(
                            {
                              ...trayBehavior,
                              quickNoteShortcut: DEFAULT_QUICK_NOTE_SHORTCUT,
                            },
                            true
                          );
                        }}
                        className="px-2.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white rounded-lg text-xs flex items-center gap-1 transition"
                        title={`Reset shortcut to default (${DEFAULT_QUICK_NOTE_SHORTCUT})`}
                      >
                        <RotateCcw size={12} />
                        Clear / Reset
                      </button>
                    </div>
                  </div>

                  {/* Quick one-click preset chips */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-zinc-500 mr-1">Presets:</span>
                    {QUICK_NOTE_SHORTCUT_PRESETS.map(preset => {
                      const isActive = trayBehavior.quickNoteShortcut === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            setRecordingQuickNoteHotkey(false);
                            void applyTrayBehavior(
                              {
                                ...trayBehavior,
                                quickNoteGlobalShortcut: true,
                                quickNoteShortcut: preset,
                              },
                              true
                            );
                          }}
                          className={`px-2 py-0.5 rounded-md font-mono text-[11px] border transition ${
                            isActive
                              ? 'bg-cyan-500/20 border-cyan-500/60 text-cyan-300 font-semibold'
                              : 'bg-zinc-900 border-zinc-700/80 text-zinc-300 hover:border-zinc-500 hover:text-white'
                          }`}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>

                  {quickNoteHotkeyFeedback && (
                    <div
                      role="status"
                      className={`px-3 py-2 rounded-lg text-[11px] flex items-center gap-2 border ${
                        quickNoteHotkeyFeedback.tone === 'error'
                          ? 'bg-red-950/40 border-red-500/40 text-red-300'
                          : quickNoteHotkeyFeedback.tone === 'success'
                          ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                          : 'bg-amber-950/40 border-amber-500/40 text-amber-300'
                      }`}
                    >
                      {quickNoteHotkeyFeedback.tone === 'error' ? (
                        <AlertTriangle size={13} className="shrink-0" />
                      ) : (
                        <CheckCircle2 size={13} className="shrink-0" />
                      )}
                      <span>{quickNoteHotkeyFeedback.text}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Note List Sorting */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-4">
                <div className="font-semibold text-white text-sm">Note List Sorting & Display</div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-zinc-400 font-medium">Sort Notes By</label>
                    <select
                      value={editorPrefs.sortBy}
                      onChange={e =>
                        onUpdateEditorPrefs({ ...editorPrefs, sortBy: e.target.value as NoteSortBy })
                      }
                      className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                    >
                      <option value="updatedAt">Updated Date</option>
                      <option value="createdAt">Created Date</option>
                      <option value="title">Title (Alphabetical)</option>
                      <option value="words">Word Count</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-zinc-400 font-medium">Sort Direction</label>
                    <select
                      value={editorPrefs.sortOrder}
                      onChange={e =>
                        onUpdateEditorPrefs({ ...editorPrefs, sortOrder: e.target.value as NoteSortOrder })
                      }
                      className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                    >
                      <option value="desc">Descending (Newest / Z–A / Most)</option>
                      <option value="asc">Ascending (Oldest / A–Z / Least)</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">Keep Pinned / Favorite Notes on Top</div>
                    <div className="text-zinc-500">Always group pinned notes above regular notes in the note list</div>
                  </div>
                  <ToggleSwitch
                    checked={editorPrefs.pinnedFirst}
                    onChange={next => onUpdateEditorPrefs({ ...editorPrefs, pinnedFirst: next })}
                    ariaLabel="Keep Pinned / Favorite Notes on Top"
                  />
                </div>
              </div>

              {/* Automatic Duplicate Prevention & Cleaner */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-white text-sm flex items-center gap-2">
                      <CopyCheck size={15} className="text-cyan-400" />
                      <span>Duplicate Prevention & Auto-Clean</span>
                    </div>
                    <div className="text-zinc-500 mt-0.5">
                      Uses SHA-256 content hashes stored on note metadata for instant deduplication on import & sync.
                    </div>
                  </div>
                  {onCleanDuplicatesNow && (
                    <button
                      type="button"
                      disabled={isCleaningDups}
                      onClick={async () => {
                        setIsCleaningDups(true);
                        setCleanResultMsg(null);
                        try {
                          const res = await onCleanDuplicatesNow();
                          setCleanResultMsg(
                            res.removedCount > 0
                              ? `Removed ${res.removedCount} duplicate note${res.removedCount === 1 ? '' : 's'}${
                                  res.deletedCount > 0 ? ' (permanently deleted)' : ' (moved to Trash)'
                                }.`
                              : 'Vault is clean — 0 duplicate notes found.'
                          );
                        } finally {
                          setIsCleaningDups(false);
                        }
                      }}
                      className="px-3.5 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-xs font-medium flex items-center gap-1.5 transition shrink-0"
                    >
                      {isCleaningDups ? <RefreshCw size={13} className="animate-spin" /> : <CopyCheck size={13} />}
                      {isCleaningDups ? 'Cleaning...' : 'Clean Duplicates Now'}
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">Auto-Clean Duplicates</div>
                    <div className="text-zinc-500">
                      Automatically skip identical SHA-256 notes and keep the newest copy when importing or syncing
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={editorPrefs.autoCleanDuplicates}
                    onChange={next => onUpdateEditorPrefs({ ...editorPrefs, autoCleanDuplicates: next })}
                    ariaLabel="Auto-Clean Duplicates"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/70">
                  <div>
                    <div className="font-medium text-zinc-200">Trash Auto-Cleanup (Permanently Delete Duplicates)</div>
                    <div className="text-zinc-500">
                      Save a snapshot to Version History and permanently delete older duplicate copies instead of keeping them in Trash
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={editorPrefs.autoCleanupDuplicateTrash}
                    onChange={next =>
                      onUpdateEditorPrefs({ ...editorPrefs, autoCleanupDuplicateTrash: next })
                    }
                    ariaLabel="Trash Auto-Cleanup"
                  />
                </div>

                {cleanResultMsg && (
                  <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 px-3 py-2 rounded-lg text-xs">
                    {cleanResultMsg}
                  </div>
                )}
              </div>

              {/* GitHub & Desktop App Auto-Updater */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-white text-sm flex items-center gap-2">
                      <GitBranch size={15} className="text-cyan-400" />
                      <span>GitHub &amp; Desktop Auto-Updater</span>
                      <span className="text-[11px] font-mono font-normal px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">
                        v{getCurrentAppVersion()}
                      </span>
                    </div>
                    <div className="text-zinc-500 mt-0.5">
                      Checks your GitHub repository releases whenever you push an update and installs desktop builds in-place.
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isCheckingUpdate}
                    onClick={async () => {
                      const savedRepo = setConfiguredGithubRepo(githubRepoInput);
                      setGithubRepoInput(savedRepo);
                      setIsCheckingUpdate(true);
                      setUpdateStatusMsg(null);
                      try {
                        const res = await checkForUpdates({ githubRepo: savedRepo });
                        if (res.status === 'available') {
                          setPendingUpdate(res.update);
                          setUpdateStatusMsg({
                            tone: 'info',
                            text: `Update v${res.update.version} is available (current: v${res.update.currentVersion}).`,
                          });
                        } else if (res.status === 'up-to-date') {
                          setPendingUpdate(null);
                          setUpdateStatusMsg({ tone: 'success', text: res.message });
                        } else if (res.status === 'unconfigured') {
                          setPendingUpdate(null);
                          setUpdateStatusMsg({ tone: 'info', text: res.message });
                        } else {
                          setUpdateStatusMsg({ tone: 'error', text: res.message });
                        }
                      } finally {
                        setIsCheckingUpdate(false);
                      }
                    }}
                    className="px-3.5 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-xs font-medium flex items-center gap-1.5 transition shrink-0"
                  >
                    <RefreshCw size={13} className={isCheckingUpdate ? 'animate-spin' : ''} />
                    {isCheckingUpdate ? 'Checking GitHub...' : 'Check for Updates'}
                  </button>
                </div>

                {/* GitHub Repository Input + Startup Check Toggle */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-zinc-800/70">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-300 block">
                      GitHub Repository (<span className="font-mono text-zinc-400">owner/repo</span>)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        placeholder="e.g. username/notenotes"
                        value={githubRepoInput}
                        onChange={(e) => setGithubRepoInput(e.target.value)}
                        onBlur={() => {
                          const saved = setConfiguredGithubRepo(githubRepoInput);
                          if (saved) setGithubRepoInput(saved);
                        }}
                        className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const saved = setConfiguredGithubRepo(githubRepoInput);
                          setGithubRepoInput(saved);
                          setUpdateStatusMsg(
                            saved
                              ? { tone: 'success', text: `Saved GitHub repo: ${saved}` }
                              : { tone: 'info', text: 'Cleared GitHub repository.' }
                          );
                        }}
                        className="px-2.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium transition"
                      >
                        Save
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 bg-zinc-900/50 border border-zinc-800/80 rounded-lg px-3 py-2">
                    <div>
                      <div className="font-medium text-zinc-200 text-xs">Auto-Check on Startup</div>
                      <div className="text-[11px] text-zinc-500">
                        Check GitHub Releases silently in the background
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={autoCheckUpdates}
                      onChange={(next) => {
                        setAutoCheckUpdates(next);
                        setAutoUpdateCheckEnabled(next);
                      }}
                      ariaLabel="Auto-Check on Startup"
                    />
                  </div>
                </div>

                {updateStatusMsg && (
                  <div
                    className={`px-3 py-2 rounded-lg text-xs border flex items-center gap-2 ${
                      updateStatusMsg.tone === 'success'
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                        : updateStatusMsg.tone === 'error'
                        ? 'bg-red-500/10 border-red-500/30 text-red-300'
                        : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-200'
                    }`}
                  >
                    {updateStatusMsg.tone === 'success' ? (
                      <CheckCircle2 size={14} className="shrink-0" />
                    ) : updateStatusMsg.tone === 'error' ? (
                      <AlertTriangle size={14} className="shrink-0" />
                    ) : (
                      <Download size={14} className="shrink-0" />
                    )}
                    <span>{updateStatusMsg.text}</span>
                  </div>
                )}

                {pendingUpdate && (
                  <div className="bg-cyan-500/10 border border-cyan-500/30 rounded-xl p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-white">
                          NoteNotes v{pendingUpdate.version} is available
                        </div>
                        <div className="text-[11px] text-cyan-200/80">
                          Current version: v{pendingUpdate.currentVersion}
                          {pendingUpdate.date ? ` · Released ${new Date(pendingUpdate.date).toLocaleDateString()}` : ''}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {pendingUpdate.mode === 'electron-updater' ? (
                          isUpdateDownloaded ? (
                            <button
                              type="button"
                              onClick={() => {
                                void pendingUpdate.relaunchApp().catch(err => {
                                  setUpdateStatusMsg({
                                    tone: 'error',
                                    text:
                                      err instanceof Error
                                        ? err.message
                                        : 'Failed to restart and install update.',
                                  });
                                });
                              }}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                            >
                              <RefreshCw size={12} /> Restart &amp; Install
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isDownloadingUpdate}
                              onClick={async () => {
                                setIsDownloadingUpdate(true);
                                setUpdateDownloadPercent(0);
                                setUpdateStatusMsg(null);
                                try {
                                  await pendingUpdate.downloadAndInstall(pct =>
                                    setUpdateDownloadPercent(pct)
                                  );
                                  setIsUpdateDownloaded(true);
                                  setIsDownloadingUpdate(false);
                                  setUpdateStatusMsg({
                                    tone: 'success',
                                    text: `Update v${pendingUpdate.version} downloaded — restarting NoteNotes to install.`,
                                  });
                                  await pendingUpdate.relaunchApp();
                                } catch (err) {
                                  setIsDownloadingUpdate(false);
                                  setUpdateStatusMsg({
                                    tone: 'error',
                                    text:
                                      err instanceof Error
                                        ? err.message
                                        : 'Failed to download desktop update.',
                                  });
                                }
                              }}
                              className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                            >
                              <Download size={12} />
                              {isDownloadingUpdate
                                ? `Downloading${updateDownloadPercent !== null ? ` ${updateDownloadPercent}%` : '...'}`
                                : 'Install & Relaunch'}
                            </button>
                          )
                        ) : pendingUpdate.installerAssets && pendingUpdate.installerAssets.length > 0 ? (
                          pendingUpdate.installerAssets.slice(0, 2).map((asset) => (
                            <a
                              key={asset.name}
                              href={asset.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                            >
                              <Download size={12} /> {asset.name}
                            </a>
                          ))
                        ) : pendingUpdate.releaseUrl ? (
                          <a
                            href={pendingUpdate.releaseUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                          >
                            <ExternalLink size={12} /> Open Release on GitHub
                          </a>
                        ) : null}
                      </div>
                    </div>
                    {pendingUpdate.body && (
                      <pre className="text-[11px] font-mono text-zinc-300 bg-zinc-950/70 border border-zinc-800 rounded-lg p-2.5 whitespace-pre-wrap max-h-28 overflow-y-auto">
                        {pendingUpdate.body}
                      </pre>
                    )}
                  </div>
                )}

                <details className="text-[11px] text-zinc-400 pt-1">
                  <summary className="cursor-pointer hover:text-zinc-200 font-medium">
                    How Windows Electron GitHub Releases work ({isElectronEnvironment() ? 'Electron Desktop Ready' : 'CI Workflow Included'})
                  </summary>
                  <div className="mt-2 space-y-1.5 bg-zinc-900/60 border border-zinc-800 rounded-lg p-3 leading-relaxed">
                    <div>
                      1. Every push to a feature branch runs <code className="text-zinc-200">.github/workflows/release-windows.yml</code> and uploads the Windows NSIS <code className="text-cyan-300">.exe</code> installer as a workflow artifact.
                    </div>
                    <div>
                      2. Every push to <code className="text-cyan-300">main</code>, a <code className="text-cyan-300">v*</code> tag, or manual workflow dispatch builds and publishes the Windows NSIS <code className="text-cyan-300">.exe</code> installer directly to GitHub Releases.
                    </div>
                  </div>
                </details>
              </div>
            </div>
          )}

          {tab === 'hotkeys' && (
            <div className="space-y-4">
              {/* Collapsible Custom Text-Expansion Hotstring / Template Builder */}
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    if (isSnippetBuilderOpen && editingSnippetId) {
                      handleCancelEditCustomHotstring();
                    } else {
                      setIsSnippetBuilderOpen(prev => !prev);
                    }
                  }}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-zinc-900/60 transition"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="p-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 shrink-0">
                      <Sparkles size={13} />
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold text-white text-xs sm:text-sm flex items-center gap-2">
                        <span>
                          {editingSnippetId
                            ? 'Edit Custom Hotstring / Template'
                            : '+ Create Custom Hotstring / Template'}
                        </span>
                        <span className="text-[11px] font-normal px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">
                          {customHotstrings.length} templates
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate">
                        Expand custom triggers like ;meet; or ;hr; into multi-line Markdown with {'{{DATE}}'} / {'{{TIME}}'}
                      </div>
                    </div>
                  </div>
                  <span className="text-zinc-400 shrink-0">
                    {isSnippetBuilderOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </span>
                </button>

                {isSnippetBuilderOpen && (
                  <form onSubmit={handleAddCustomHotstring} className="px-4 pb-4 pt-2 border-t border-zinc-800/80 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-zinc-400 font-medium">Trigger String (min 2 chars, no spaces)</label>
                        <input
                          type="text"
                          required
                          value={newTrigger}
                          onChange={e => setNewTrigger(e.target.value.replace(/\s/g, ''))}
                          placeholder="e.g. ;sig; or ::adr"
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 font-mono text-emerald-300 focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-zinc-400 font-medium">Description (optional)</label>
                        <input
                          type="text"
                          value={newDescription}
                          onChange={e => setNewDescription(e.target.value)}
                          placeholder="e.g. Meeting notes template"
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-zinc-400 font-medium">Replacement Markdown Text</label>
                        <span className="text-[11px] text-zinc-500">
                          Variables: <code className="text-emerald-300">{'{{DATE}}'}</code>{' '}
                          <code className="text-emerald-300">{'{{TIME}}'}</code>{' '}
                          <code className="text-emerald-300">{'{{DATETIME}}'}</code>
                        </span>
                      </div>
                      <textarea
                        required
                        rows={4}
                        value={newReplacement}
                        onChange={e => setNewReplacement(e.target.value)}
                        placeholder="Multi-line Markdown text or template to insert when the trigger is typed..."
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 font-mono text-white focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={newTrigger.trim().length < 2 || !newReplacement}
                        className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white px-4 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                      >
                        <Plus size={14} /> {editingSnippetId ? 'Save Changes' : 'Add Custom Hotstring'}
                      </button>
                      {editingSnippetId && (
                        <button
                          type="button"
                          onClick={handleCancelEditCustomHotstring}
                          className="bg-zinc-800 hover:bg-zinc-700 text-zinc-300 px-3 py-2 rounded-lg font-medium transition"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </form>
                )}
              </div>

              {/* Hotstring Quick Info */}
              <div className="bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3">
                <div>
                  <span className="font-semibold text-white">Dual Trigger Support:</span> Trigger any tool with a{' '}
                  <span className="font-mono bg-zinc-900 px-1.5 py-0.5 rounded text-cyan-300">Hotkey Combo</span> (like{' '}
                  <span className="font-mono">Ctrl+Shift+-</span>) OR type a{' '}
                  <span className="font-mono bg-zinc-900 px-1.5 py-0.5 rounded text-emerald-300">Hotstring</span> directly in the editor (like{' '}
                  <span className="font-mono text-emerald-300">;l;</span> or <span className="font-mono text-emerald-300">;meet;</span>).
                </div>
              </div>

              {/* Filter bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
                  {([
                    { id: 'all', label: 'All' },
                    { id: 'markdown', label: 'Rich Markdown Tools' },
                    { id: 'note', label: 'Note Options' },
                    { id: 'app', label: 'Workspace' },
                    { id: 'custom', label: `Custom Snippets (${customHotstrings.length})` },
                  ] as { id: 'all' | ShortcutCategory | 'custom'; label: string }[]).map(c => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setCategoryFilter(c.id)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                        categoryFilter === c.id ? 'bg-zinc-800 text-cyan-400' : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-60">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder="Search tool, hotkey, or ;hotstring;..."
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              {conflictMsg && (
                <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 px-3 py-2 rounded-lg flex items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>{conflictMsg}</span>
                </div>
              )}

              {/* Custom Multi-Line Hotstrings & Templates List */}
              {(categoryFilter === 'all' || categoryFilter === 'custom') && (
                <div className="border border-zinc-800 rounded-xl divide-y divide-zinc-800 bg-zinc-950/60 overflow-hidden">
                  <div className="px-4 py-2 bg-zinc-900/80 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                      Custom Multi-Line Hotstrings &amp; Templates ({filteredCustomHotstrings.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSnippetId(null);
                        setNewTrigger('');
                        setNewDescription('');
                        setNewReplacement('');
                        setIsSnippetBuilderOpen(true);
                      }}
                      className="text-[11px] text-cyan-400 hover:text-cyan-300 font-medium flex items-center gap-1"
                    >
                      <Plus size={12} /> New Template
                    </button>
                  </div>
                  {filteredCustomHotstrings.length === 0 ? (
                    <div className="p-4 text-center text-zinc-500">
                      {customHotstrings.length === 0
                        ? 'No custom snippets configured yet.'
                        : 'No custom hotstrings match your search.'}
                    </div>
                  ) : (
                    filteredCustomHotstrings.map(item => (
                      <div key={item.id} className="p-3.5 flex items-start justify-between gap-4 hover:bg-zinc-900/40 transition">
                        <div className="space-y-1.5 flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-xs bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 px-2 py-0.5 rounded">
                              {item.trigger}
                            </span>
                            {item.description && (
                              <span className="text-zinc-300 text-xs font-medium truncate">{item.description}</span>
                            )}
                          </div>
                          <pre className="text-[11px] font-mono text-zinc-300 bg-zinc-900/80 border border-zinc-800 rounded-lg p-2.5 whitespace-pre-wrap break-words">
                            {item.replacement}
                          </pre>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleStartEditCustomHotstring(item)}
                            className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-cyan-400 transition"
                            title="Edit custom hotstring"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (editingSnippetId === item.id) {
                                handleCancelEditCustomHotstring();
                              }
                              onUpdateCustomHotstrings(customHotstrings.filter(c => c.id !== item.id));
                            }}
                            className="p-1.5 hover:bg-red-500/10 rounded-lg text-zinc-500 hover:text-red-400 transition"
                            title="Delete custom hotstring"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* Built-in Hotkeys & Hotstrings Column Header + Rows */}
              {categoryFilter !== 'custom' && (
                <div className="border border-zinc-800 rounded-xl divide-y divide-zinc-800/80 bg-zinc-950/60 overflow-hidden">
                  <div className="hidden md:grid grid-cols-[1fr_195px_185px] gap-3 px-4 py-2 bg-zinc-900/80 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                    <span>Command</span>
                    <span>Hotkey Combination</span>
                    <span>Typed Hotstring</span>
                  </div>

                  {filteredShortcuts.length === 0 ? (
                    <div className="p-5 text-center text-zinc-500">
                      No built-in commands match your search.
                    </div>
                  ) : (
                    filteredShortcuts.map(def => {
                      const isRecording = recordingId === def.id;
                      const currentKey = shortcuts[def.id] || '';
                      const currentHotstring = hotstrings[def.id] || '';
                      const defaultHotstring = def.defaultHotstring || '';
                      const isCustomKey = currentKey !== def.defaultKeys;
                      const isCustomHs = currentHotstring !== defaultHotstring;

                      return (
                        <div
                          key={def.id}
                          className="flex flex-col md:grid md:grid-cols-[1fr_195px_185px] md:items-center gap-2.5 px-4 py-2.5 hover:bg-zinc-900/50 transition"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-white flex items-center gap-2">
                              <span>{def.label}</span>
                              {(isCustomKey || isCustomHs) && (
                                <span className="text-[10px] text-cyan-400 font-normal">Customized</span>
                              )}
                            </div>
                            <div className="text-[11px] text-zinc-500 truncate">{def.description}</div>
                          </div>

                          {/* Hotkey Combo */}
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setRecordingId(isRecording ? null : def.id)}
                              className={`w-[132px] px-2.5 py-1.5 rounded-lg font-mono text-xs border text-center truncate transition ${
                                isRecording
                                  ? 'bg-cyan-600/20 border-cyan-400 text-cyan-300 animate-pulse'
                                  : currentKey
                                  ? 'bg-zinc-900 border-zinc-700 text-zinc-200 hover:border-cyan-500'
                                  : 'bg-zinc-900/50 border-zinc-800 text-zinc-500 hover:border-zinc-600'
                              }`}
                              title="Click and press new shortcut key combo"
                            >
                              {isRecording ? 'Press keys...' : currentKey || 'Unassigned'}
                            </button>
                            {currentKey && (
                              <button
                                type="button"
                                onClick={() => onUpdateShortcuts({ ...shortcuts, [def.id]: '' })}
                                className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-500 hover:text-red-400"
                                title="Clear hotkey"
                              >
                                <Eraser size={12} />
                              </button>
                            )}
                            {isCustomKey && (
                              <button
                                type="button"
                                onClick={() => onUpdateShortcuts({ ...shortcuts, [def.id]: def.defaultKeys })}
                                className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-500 hover:text-white"
                                title={`Reset hotkey (${def.defaultKeys})`}
                              >
                                <RotateCcw size={12} />
                              </button>
                            )}
                          </div>

                          {/* Hotstring Input */}
                          <div className="flex items-center gap-1 shrink-0">
                            <input
                              type="text"
                              value={currentHotstring}
                              onChange={e => handleHotstringChange(def.id, e.target.value)}
                              placeholder="e.g. ;l;"
                              className={`w-[122px] px-2.5 py-1.5 rounded-lg font-mono text-xs border bg-zinc-900 focus:outline-none focus:border-emerald-500 transition ${
                                currentHotstring
                                  ? 'border-emerald-500/40 text-emerald-300'
                                  : 'border-zinc-800 text-zinc-400 placeholder-zinc-600'
                              }`}
                              title="Type this sequence (min 2 chars, no spaces) in the editor to trigger automatically"
                            />
                            {currentHotstring && (
                              <button
                                type="button"
                                onClick={() => handleHotstringChange(def.id, '')}
                                className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-500 hover:text-red-400"
                                title="Clear hotstring"
                              >
                                <Eraser size={12} />
                              </button>
                            )}
                            {isCustomHs && (
                              <button
                                type="button"
                                onClick={() => handleHotstringChange(def.id, defaultHotstring)}
                                className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-500 hover:text-white"
                                title={`Reset hotstring (${defaultHotstring || 'none'})`}
                              >
                                <RotateCcw size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'sync' &&
            syncConfig &&
            onUpdateSyncConfig &&
            onTriggerSync &&
            onBackupToGoogleDrive &&
            driveBackupStatus &&
            onScanGoogleDrive &&
            onImportCloudDirectory &&
            onImportNotes &&
            onCleanDuplicatesNow && (
              <SyncSettingsModal
                embedded
                isOpen={isOpen}
                onClose={onClose}
                activeProfile={activeProfile}
                syncConfig={syncConfig}
                onUpdateSyncConfig={onUpdateSyncConfig}
                onTriggerSync={onTriggerSync}
                onBackupToGoogleDrive={onBackupToGoogleDrive}
                driveBackupStatus={driveBackupStatus}
                onScanGoogleDrive={onScanGoogleDrive}
                onImportCloudDirectory={onImportCloudDirectory}
                onImportSpecificDriveFiles={onImportSpecificDriveFiles}
                notebooks={notebooks}
                isSyncing={isSyncing}
                syncProgress={syncProgress}
                onUpdateSyncProgress={onUpdateSyncProgress}
                notes={notes}
                onImportNotes={onImportNotes}
                editorPrefs={editorPrefs}
                onUpdateEditorPrefs={onUpdateEditorPrefs}
                onCleanDuplicatesNow={onCleanDuplicatesNow}
                onCreateDatedSnapshot={onCreateDatedSnapshot}
                syncPaused={syncPaused}
                onToggleSyncPaused={onToggleSyncPaused}
                driveSessionExpired={driveSessionExpired}
                onReconnectGoogleDrive={onReconnectGoogleDrive}
                nextAutoSyncAt={nextAutoSyncAt}
              />
            )}

          {tab === 'plugins' && <PluginsTab />}

          {tab === 'import' && onImportFiles && (
            <ImportAppsModal
              embedded
              isOpen={isOpen}
              onClose={onClose}
              onImportFiles={onImportFiles}
              isSyncing={isSyncing}
              syncProgress={syncProgress}
              activeProfile={activeProfile}
              notes={notes}
              onUpdateSyncProgress={onUpdateSyncProgress}
              onImportNotes={onImportNotes}
              syncConfig={syncConfig}
              onUpdateSyncConfig={onUpdateSyncConfig}
              onImportCloudDirectory={onImportCloudDirectory}
              onImportSpecificDriveFiles={onImportSpecificDriveFiles}
              notebooks={notebooks}
              driveSessionExpired={driveSessionExpired}
            />
          )}
        </div>
      </div>
    </div>
  );
};
