import { useCallback, useEffect, useRef, useState } from 'react';
import { useNotesVault } from './useNotesVault';
import { matchesShortcut } from '../services/shortcuts';
import { ShortcutActionId, VaultProfile } from '../types/note';
import { handleWebOAuthPopupReturnIfPresent } from '../services/auth/directOAuth';
import {
  getElectronDesktopBridge,
  getTrayBehaviorSettings,
  matchesElectronAccelerator,
  syncTraySettingsToElectron,
} from '../services/desktopTraySettings';
import { pluginManager } from '../services/plugins/pluginManager';
import { applyWorkspaceTheme } from '../services/themes';
import { applyEditorTypography } from '../services/fonts';

export function useWorkspaceEffects(vault: ReturnType<typeof useNotesVault>) {
  const [pinUnlockProfile, setPinUnlockProfile] = useState<VaultProfile | null>(null);
  const [isQuickNoteOverlayOpen, setIsQuickNoteOverlayOpen] = useState(false);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [noteMoverTargetIds, setNoteMoverTargetIds] = useState<string[] | null>(null);
  const [folderMoverSourcePath, setFolderMoverSourcePath] = useState<string | null>(null);

  useEffect(() => {
    setSelectedNoteIds([]);
    setFolderMoverSourcePath(null);
  }, [vault.activeProfileId, vault.selectedNotebook, vault.selectedTag, vault.viewFilter]);

  useEffect(() => {
    if (selectedNoteIds.length === 0) return;
    const validIds = new Set(vault.filteredNotes.map(n => n.id));
    setSelectedNoteIds(prev => {
      const next = prev.filter(id => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [vault.filteredNotes, selectedNoteIds.length]);

  const openNoteMover = useCallback(
    (explicitIds?: string[]) => {
      if (explicitIds && explicitIds.length > 0) {
        setNoteMoverTargetIds(explicitIds);
        return;
      }
      if (selectedNoteIds.length > 0) {
        setNoteMoverTargetIds(selectedNoteIds);
        return;
      }
      if (vault.activeNote) {
        setNoteMoverTargetIds([vault.activeNote.id]);
      }
    },
    [selectedNoteIds, vault.activeNote]
  );

  const closeNoteMover = useCallback(() => {
    setNoteMoverTargetIds(null);
  }, []);

  const openFolderMover = useCallback((folderPath: string) => {
    const clean = (folderPath || '').trim();
    if (clean) {
      setFolderMoverSourcePath(clean);
    }
  }, []);

  const closeFolderMover = useCallback(() => {
    setFolderMoverSourcePath(null);
  }, []);

  const showToastRef = useRef(vault.showToast);
  showToastRef.current = vault.showToast;
  const vaultRef = useRef(vault);
  vaultRef.current = vault;

  useEffect(() => {
    handleWebOAuthPopupReturnIfPresent();
  }, []);

  useEffect(() => {
    pluginManager.setNoticeHandler((message, tone) => {
      showToastRef.current(message, tone);
    });
    pluginManager.setVaultContextProvider({
      getActiveProfileName: () => vaultRef.current.activeProfile?.name || 'Default',
      getActiveNote: () => vaultRef.current.activeNote || null,
      appendToActiveNote: async (text: string) => {
        const active = vaultRef.current.activeNote;
        if (!active || active.locked) return false;
        const nextContent = active.content ? `${active.content}\n${text}` : text;
        vaultRef.current.updateNote(active.id, { content: nextContent });
        return true;
      },
      createNote: async opts => {
        const created = await vaultRef.current.createNote(
          opts.title || 'Untitled Note',
          opts.notebook,
          opts.content || '',
          Boolean(opts.isTodo)
        );
        return created?.id || null;
      },
    });
    void pluginManager.initialize();
    return () => {
      pluginManager.setNoticeHandler(null);
      pluginManager.setVaultContextProvider(null);
    };
  }, []);

  useEffect(() => {
    const initialTray = getTrayBehaviorSettings();
    if (getElectronDesktopBridge()?.isElectron) {
      document.body.classList.add('is-electron');
      document.documentElement.setAttribute('data-electron', 'true');
      void syncTraySettingsToElectron({
        minimizeToTray: initialTray.minimizeToTray,
        quickNoteGlobalShortcut: initialTray.quickNoteGlobalShortcut,
        quickNoteShortcut: initialTray.quickNoteShortcut,
      });
    }
  }, []);

  useEffect(() => {
    applyWorkspaceTheme(vault.editorPrefs.theme || 'dark');
  }, [vault.editorPrefs.theme]);

  useEffect(() => {
    applyEditorTypography(vault.editorPrefs.editorFont || 'system-sans');
  }, [vault.editorPrefs.editorFont]);

  useEffect(() => {
    let styleEl = document.getElementById('notenotes-custom-css') as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'notenotes-custom-css';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = vault.editorPrefs.customCss || '';
  }, [vault.editorPrefs.customCss]);

  const handleOpenQuickNote = useCallback(() => {
    const api = getElectronDesktopBridge();
    if (api?.isElectron && api.openQuickNoteWindow) {
      void api.openQuickNoteWindow();
      return;
    }
    setIsQuickNoteOverlayOpen(true);
  }, []);

  const openNoteTab = useCallback(
    (id: string) => {
      vault.setActiveNoteId(id);
      if (!vault.openTabs.includes(id)) {
        vault.setOpenTabs(prev => [...prev, id]);
      }
    },
    [vault]
  );

  const runActionById = useCallback(
    (id: ShortcutActionId) => {
      const active = vault.activeNote;
      const map: Partial<Record<ShortcutActionId, () => void>> = {
        'app.commandPalette': () => vault.setIsCommandPaletteOpen(p => !p),
        'app.globalTasks': () => vault.setIsTaskModalOpen(p => !p),
        'app.vaultStats': () => vault.setIsStatsModalOpen(p => !p),
        'app.syncNow': () => vault.triggerSync(),
        'app.toggleSidebar': () => vault.setIsSidebarOpen(p => !p),
        'app.toggleNoteList': () => vault.setIsNoteListOpen(p => !p),
        'app.toggleInspector': () => vault.setIsInspectorOpen(p => !p),
        'app.cycleLayout': () => vault.cycleEditorMode(),
        'app.openOptions': () => {
          if (vault.isOptionsModalOpen) {
            vault.setIsOptionsModalOpen(false);
          } else {
            vault.openOptionsModal('options');
          }
        },
        'app.openQuickNote': () => handleOpenQuickNote(),
        'note.newNote': () => vault.createNote('Untitled Note', undefined, '', false),
        'note.newTodo': () => vault.createNote('Untitled To-do', undefined, '', true),
        'note.findInNote': () => vault.setIsFindReplaceOpen(p => !p),
        'note.properties': () => vault.setIsNotePropertiesOpen(p => !p),
        'note.moveToFolder': () => openNoteMover(),
        'note.toggleTodoDone': () => active && vault.toggleTodoCompleted(active.id),
        'note.duplicate': () => active && vault.duplicateNote(active.id),
        'note.togglePin': () => active && vault.togglePin(active.id),
        'note.toggleLock': () => active && vault.toggleLockNote(active.id),
        'note.exportMarkdown': () => active && vault.exportSingleNoteMarkdown(active),
      };
      map[id]?.();
    },
    [vault, handleOpenQuickNote, openNoteMover]
  );

  const runPluginEditorAction = useCallback(
    async (actionKey: string) => {
      const targetNote = vault.activeNote;
      const res = await pluginManager.executeEditorAction(actionKey, targetNote);
      if (res.ok && res.patch && targetNote) {
        if (targetNote.locked) {
          vault.showToast('Note is locked (read-only). Unlock it to apply plugin edits.', 'info');
          return;
        }
        vault.updateNote(targetNote.id, res.patch);
      }
    },
    [vault]
  );

  const runPluginNoteTransformer = useCallback(
    async (transformerKey: string, mode: 'apply' | 'export') => {
      const targetNote = vault.activeNote;
      if (!targetNote) {
        vault.showToast('Select a note first to run a plugin transformer.', 'info');
        return;
      }
      const res = await pluginManager.executeNoteTransformer(transformerKey, targetNote.content);
      if (!res.ok || typeof res.markdown !== 'string') return;

      if (mode === 'apply') {
        if (targetNote.locked) {
          vault.showToast('Note is locked (read-only). Unlock it to apply transformer output.', 'info');
          return;
        }
        vault.updateNote(targetNote.id, { content: res.markdown });
        vault.showToast(`Applied transformer: ${res.label || 'Plugin'}`, 'success');
        return;
      }

      const safeSlug =
        (targetNote.title || 'note')
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'note';
      const blob = new Blob([res.markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeSlug}-transformed.md`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      vault.showToast(`Exported transformed Markdown (${res.label || 'Plugin'})`, 'success');
    },
    [vault]
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        selectedNoteIds.length > 0 &&
        !noteMoverTargetIds &&
        !folderMoverSourcePath &&
        !vault.isCommandPaletteOpen &&
        !vault.isOptionsModalOpen &&
        !vault.isTaskModalOpen &&
        !vault.isStatsModalOpen &&
        !vault.isProfileModalOpen &&
        !vault.isNotePropertiesOpen &&
        !vault.isHistoryDrawerOpen &&
        !vault.isFindReplaceOpen &&
        !vault.bulkDeletePrompt &&
        !vault.emptyVaultPrompt &&
        !pinUnlockProfile &&
        !isQuickNoteOverlayOpen
      ) {
        setSelectedNoteIds([]);
        return;
      }
      const settings = getTrayBehaviorSettings();
      if (
        settings.quickNoteGlobalShortcut &&
        settings.quickNoteShortcut &&
        matchesElectronAccelerator(e, settings.quickNoteShortcut)
      ) {
        e.preventDefault();
        handleOpenQuickNote();
        return;
      }
      const entries = Object.entries(vault.shortcuts) as [ShortcutActionId, string][];
      for (const [id, combo] of entries) {
        if (!id.startsWith('md.') && matchesShortcut(e, combo)) {
          e.preventDefault();
          runActionById(id);
          return;
        }
      }
      const pluginSnapshot = pluginManager.getSnapshot();
      if (pluginSnapshot.communityPluginsEnabled) {
        for (const action of pluginSnapshot.editorActions) {
          if (action.shortcut && matchesShortcut(e, action.shortcut)) {
            e.preventDefault();
            void runPluginEditorAction(action.key);
            return;
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    vault.shortcuts,
    runActionById,
    runPluginEditorAction,
    handleOpenQuickNote,
    selectedNoteIds.length,
    noteMoverTargetIds,
    folderMoverSourcePath,
    vault.isCommandPaletteOpen,
    vault.isOptionsModalOpen,
    vault.isTaskModalOpen,
    vault.isStatsModalOpen,
    vault.isProfileModalOpen,
    vault.isNotePropertiesOpen,
    vault.isHistoryDrawerOpen,
    vault.isFindReplaceOpen,
    vault.bulkDeletePrompt,
    vault.emptyVaultPrompt,
    pinUnlockProfile,
    isQuickNoteOverlayOpen,
  ]);

  const handleSelectNoteByTitle = useCallback(
    (title: string) => {
      const found = vault.notes.find(n => n.title.toLowerCase() === title.toLowerCase() && !n.trash);
      if (found) openNoteTab(found.id);
      else vault.createNote(title);
    },
    [vault, openNoteTab]
  );

  const handleSidebarSelectProfile = useCallback(
    (profile: VaultProfile) => {
      if (profile.id === vault.activeProfileId) return;
      if (profile.pinHash) {
        setPinUnlockProfile(profile);
        return;
      }
      void vault.switchProfile(profile.id);
    },
    [vault]
  );

  return {
    pinUnlockProfile,
    setPinUnlockProfile,
    isQuickNoteOverlayOpen,
    setIsQuickNoteOverlayOpen,
    selectedNoteIds,
    setSelectedNoteIds,
    noteMoverTargetIds,
    openNoteMover,
    closeNoteMover,
    folderMoverSourcePath,
    openFolderMover,
    closeFolderMover,
    handleOpenQuickNote,
    openNoteTab,
    runActionById,
    runPluginEditorAction,
    runPluginNoteTransformer,
    handleSelectNoteByTitle,
    handleSidebarSelectProfile,
  };
}
