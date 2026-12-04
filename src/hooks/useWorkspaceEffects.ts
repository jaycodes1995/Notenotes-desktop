import { useCallback, useEffect, useState } from 'react';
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

export function useWorkspaceEffects(vault: ReturnType<typeof useNotesVault>) {
  const [pinUnlockProfile, setPinUnlockProfile] = useState<VaultProfile | null>(null);
  const [isQuickNoteOverlayOpen, setIsQuickNoteOverlayOpen] = useState(false);

  useEffect(() => {
    handleWebOAuthPopupReturnIfPresent();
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
    document.documentElement.setAttribute('data-theme', vault.editorPrefs.theme || 'dark');
  }, [vault.editorPrefs.theme]);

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
        'note.toggleTodoDone': () => active && vault.toggleTodoCompleted(active.id),
        'note.duplicate': () => active && vault.duplicateNote(active.id),
        'note.togglePin': () => active && vault.togglePin(active.id),
        'note.toggleLock': () => active && vault.toggleLockNote(active.id),
        'note.exportMarkdown': () => active && vault.exportSingleNoteMarkdown(active),
      };
      map[id]?.();
    },
    [vault, handleOpenQuickNote]
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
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
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [vault.shortcuts, runActionById, handleOpenQuickNote]);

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
    handleOpenQuickNote,
    openNoteTab,
    runActionById,
    handleSelectNoteByTitle,
    handleSidebarSelectProfile,
  };
}
