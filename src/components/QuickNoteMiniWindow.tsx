import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bold,
  Check,
  CheckSquare,
  Clock,
  ExternalLink,
  Folder,
  List,
  Pin,
  PinOff,
  Plus,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { Note } from '../types/note';
import {
  getActiveProfile,
  getActiveProfileId,
  getProfileColorPreset,
  listProfiles,
  updateProfileNoteCount,
} from '../services/profileManager';
import {
  closeProfileDatabase,
  openProfileDatabase,
  readProfileQuickCache,
  writeProfileQuickCache,
} from '../services/localVault';
import { computeNoteContentHash } from '../services/duplicateScanner';
import {
  broadcastVaultExternalUpdate,
  getElectronDesktopBridge,
} from '../services/desktopTraySettings';

export interface QuickNoteMiniWindowProps {
  mode: 'window' | 'overlay';
  onClose?: () => void;
  // Optional live props in overlay mode (when rendered inside main App)
  activeProfileId?: string;
  notebooks?: string[];
  notes?: Note[];
  activeNote?: Note | null;
  selectedNotebook?: string | null;
  onExternalNoteSaved?: (note: Note, profileId: string) => void;
}

type CaptureMode = 'new' | 'append';

function formatQuickDateTime(ts: number): string {
  const d = new Date(ts);
  const datePart = d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
  const timePart = d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart}, ${timePart}`;
}

function formatStudyTimestamp(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `[${hh}:${mm}] `;
}

function expandNotebookHierarchy(paths: string[]): string[] {
  const set = new Set<string>();
  for (const raw of paths) {
    const parts = (raw || '')
      .split('/')
      .map(s => s.trim())
      .filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      set.add(acc);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export const QuickNoteMiniWindow: React.FC<QuickNoteMiniWindowProps> = ({
  mode,
  onClose,
  activeProfileId: propProfileId,
  notebooks: propNotebooks,
  notes: propNotes,
  activeNote: propActiveNote,
  selectedNotebook: propSelectedNotebook,
  onExternalNoteSaved,
}) => {
  const [standaloneProfileId, setStandaloneProfileId] = useState<string>(() => getActiveProfileId());
  const [standaloneNotebooks, setStandaloneNotebooks] = useState<string[]>([]);
  const [standaloneNotes, setStandaloneNotes] = useState<Note[]>([]);
  const [standaloneActiveNoteId, setStandaloneActiveNoteId] = useState<string>('');

  const effectiveProfileId = propProfileId || standaloneProfileId;
  const activeProfile = useMemo(() => {
    return listProfiles().find(p => p.id === effectiveProfileId) || getActiveProfile();
  }, [effectiveProfileId]);
  const profileColor = getProfileColorPreset(activeProfile.color);

  const effectiveNotes = propNotes || standaloneNotes;
  const effectiveNotebooks = useMemo(() => {
    if (propNotebooks) return propNotebooks;
    const raw: string[] = [...standaloneNotebooks];
    for (const n of standaloneNotes) {
      if (n.notebook) raw.push(n.notebook);
    }
    return expandNotebookHierarchy(raw);
  }, [propNotebooks, standaloneNotebooks, standaloneNotes]);

  const effectiveActiveNote = useMemo(() => {
    if (propActiveNote !== undefined) return propActiveNote;
    const activeNotes = standaloneNotes.filter(n => !n.trash);
    return (
      activeNotes.find(n => n.id === standaloneActiveNoteId) ||
      [...activeNotes].sort((a, b) => b.updatedAt - a.updatedAt)[0] ||
      null
    );
  }, [propActiveNote, standaloneNotes, standaloneActiveNoteId]);

  const [captureMode, setCaptureMode] = useState<CaptureMode>('new');
  const [selectedFolder, setSelectedFolder] = useState<string>(
    () => propSelectedNotebook || propActiveNote?.notebook || ''
  );
  const [appendTargetNoteId, setAppendTargetNoteId] = useState<string>('');
  const [titleInput, setTitleInput] = useState<string>('');
  const [bodyInput, setBodyInput] = useState<string>('');
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [errorFeedback, setErrorFeedback] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const initializedFolderRef = useRef<boolean>(false);

  const refreshStandaloneVault = useCallback(async () => {
    if (mode !== 'window') return;
    const pid = getActiveProfileId();
    setStandaloneProfileId(pid);

    const cache = readProfileQuickCache(pid);
    if (cache?.editorPrefs?.theme) {
      document.documentElement.setAttribute('data-theme', cache.editorPrefs.theme);
    }
    if (cache?.activeNoteId) {
      setStandaloneActiveNoteId(cache.activeNoteId);
    }
    if (cache?.customNotebooks) {
      setStandaloneNotebooks(cache.customNotebooks);
    }

    const db = await openProfileDatabase(pid);
    try {
      const [allNotes, savedNbs, savedPrefs] = await Promise.all([
        db.getAll('notes'),
        db.get('config', 'customNotebooks'),
        db.get('config', 'editorPrefs'),
      ]);
      setStandaloneNotes(allNotes);
      if (Array.isArray(savedNbs) && savedNbs.every((x): x is string => typeof x === 'string')) {
        setStandaloneNotebooks(savedNbs);
      }
      if (savedPrefs && !Array.isArray(savedPrefs) && 'theme' in savedPrefs && savedPrefs.theme) {
        document.documentElement.setAttribute('data-theme', savedPrefs.theme);
      }
      if (!initializedFolderRef.current) {
        const activeFromCache = allNotes.find(n => !n.trash && n.id === cache?.activeNoteId);
        if (activeFromCache?.notebook) {
          setSelectedFolder(activeFromCache.notebook);
        }
        initializedFolderRef.current = true;
      }
    } finally {
      closeProfileDatabase(db);
    }
  }, [mode]);

  useEffect(() => {
    void refreshStandaloneVault();
  }, [refreshStandaloneVault]);

  useEffect(() => {
    if (mode !== 'window') return;
    const api = getElectronDesktopBridge();
    const unsubFocus = api?.onQuickNoteFocus?.(() => {
      void refreshStandaloneVault();
      setTimeout(() => textareaRef.current?.focus(), 40);
    });
    const onWinFocus = () => {
      void refreshStandaloneVault();
    };
    window.addEventListener('focus', onWinFocus);
    return () => {
      unsubFocus?.();
      window.removeEventListener('focus', onWinFocus);
    };
  }, [mode, refreshStandaloneVault]);

  useEffect(() => {
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 30);
  }, []);

  // Keep append target synced with active note or selected folder notes
  const appendCandidates = useMemo(() => {
    const active = effectiveNotes.filter(n => !n.trash);
    const sorted = [...active].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!selectedFolder) return sorted.slice(0, 30);
    const inFolder = sorted.filter(
      n => n.notebook === selectedFolder || n.notebook.startsWith(`${selectedFolder}/`)
    );
    return (inFolder.length > 0 ? inFolder : sorted).slice(0, 30);
  }, [effectiveNotes, selectedFolder]);

  const resolvedAppendTarget = useMemo(() => {
    if (appendTargetNoteId) {
      const explicit = effectiveNotes.find(n => !n.trash && n.id === appendTargetNoteId);
      if (explicit) return explicit;
    }
    if (effectiveActiveNote && !effectiveActiveNote.trash) {
      return effectiveActiveNote;
    }
    return appendCandidates[0] || null;
  }, [appendTargetNoteId, effectiveNotes, effectiveActiveNote, appendCandidates]);

  const handleCloseWindow = useCallback(() => {
    if (mode === 'window') {
      const api = getElectronDesktopBridge();
      if (api?.closeQuickNoteWindow) {
        void api.closeQuickNoteWindow();
        return;
      }
      window.close();
      return;
    }
    onClose?.();
  }, [mode, onClose]);

  const handleToggleAlwaysOnTop = useCallback(() => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    if (mode === 'window') {
      const api = getElectronDesktopBridge();
      void api?.setQuickNoteAlwaysOnTop?.(next);
    }
  }, [alwaysOnTop, mode]);

  const insertAtCursor = useCallback((transform: (selected: string) => { text: string; selectOffset?: [number, number] }) => {
    const el = textareaRef.current;
    if (!el) {
      const res = transform('');
      setBodyInput(prev => prev + res.text);
      return;
    }
    const start = el.selectionStart ?? bodyInput.length;
    const end = el.selectionEnd ?? bodyInput.length;
    const selected = bodyInput.slice(start, end);
    const { text, selectOffset } = transform(selected);
    const nextVal = bodyInput.slice(0, start) + text + bodyInput.slice(end);
    setBodyInput(nextVal);
    requestAnimationFrame(() => {
      el.focus();
      if (selectOffset) {
        el.setSelectionRange(start + selectOffset[0], start + selectOffset[1]);
      } else {
        const pos = start + text.length;
        el.setSelectionRange(pos, pos);
      }
    });
  }, [bodyInput]);

  const handleBold = useCallback(() => {
    insertAtCursor(selected => {
      if (selected) {
        return { text: `**${selected}**`, selectOffset: [2, 2 + selected.length] };
      }
      return { text: '**bold**', selectOffset: [2, 6] };
    });
  }, [insertAtCursor]);

  const handleBullet = useCallback(() => {
    insertAtCursor(selected => {
      const prefix = bodyInput.length > 0 && !bodyInput.endsWith('\n') ? '\n- ' : '- ';
      return { text: `${prefix}${selected}` };
    });
  }, [bodyInput, insertAtCursor]);

  const handleTask = useCallback(() => {
    insertAtCursor(selected => {
      const prefix = bodyInput.length > 0 && !bodyInput.endsWith('\n') ? '\n- [ ] ' : '- [ ] ';
      return { text: `${prefix}${selected}` };
    });
  }, [bodyInput, insertAtCursor]);

  const handleTimestamp = useCallback(() => {
    const stamp = formatStudyTimestamp(Date.now());
    insertAtCursor(selected => ({ text: `${stamp}${selected}` }));
  }, [insertAtCursor]);

  const handleSave = useCallback(
    async (action: 'close' | 'new') => {
      const trimmedBody = bodyInput.trimEnd();
      const trimmedTitle = titleInput.trim();
      if (!trimmedBody && !trimmedTitle) {
        setErrorFeedback('Type a quick note or title first.');
        textareaRef.current?.focus();
        return;
      }

      setIsSaving(true);
      setErrorFeedback(null);

      try {
        const now = Date.now();
        const pid = effectiveProfileId;
        const db = await openProfileDatabase(pid);
        let savedNote: Note;

        try {
          if (captureMode === 'append' && resolvedAppendTarget) {
            const freshTarget = (await db.get('notes', resolvedAppendTarget.id)) || resolvedAppendTarget;
            const existingContent = freshTarget.content || '';
            const separator = existingContent.trim().length > 0 ? '\n\n' : '';
            const addition = trimmedBody || trimmedTitle;
            const nextContent = `${existingContent}${separator}${addition}`;
            const contentHash = await computeNoteContentHash(nextContent);
            savedNote = {
              ...freshTarget,
              content: nextContent,
              contentHash,
              updatedAt: now,
              rev: (freshTarget.rev || 1) + 1,
              trash: false,
            };
          } else {
            const finalTitle = trimmedTitle || `Quick Note — ${formatQuickDateTime(now)}`;
            const finalContent = trimmedBody;
            const contentHash = await computeNoteContentHash(finalContent);
            savedNote = {
              id: `qn_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
              title: finalTitle,
              content: finalContent,
              contentHash,
              notebook: selectedFolder,
              tags: [],
              pinned: false,
              trash: false,
              createdAt: now,
              updatedAt: now,
              rev: 1,
              isTodo: false,
              todoCompleted: false,
              todoDue: null,
              locked: false,
              history: [],
            };
          }

          await db.put('notes', savedNote);

          const allUpdatedNotes = await db.getAll('notes');
          const existingCache = readProfileQuickCache(pid);
          writeProfileQuickCache(pid, {
            ...(existingCache || {}),
            notes: allUpdatedNotes,
            activeNoteId: savedNote.id,
          });
          updateProfileNoteCount(
            pid,
            allUpdatedNotes.filter(n => !n.trash).length
          );

          if (mode === 'window') {
            setStandaloneNotes(allUpdatedNotes);
            setStandaloneActiveNoteId(savedNote.id);
          }
        } finally {
          closeProfileDatabase(db);
        }

        // Notify main NoteNotes window immediately via Electron IPC & BroadcastChannel
        broadcastVaultExternalUpdate({ note: savedNote, profileId: pid });
        onExternalNoteSaved?.(savedNote, pid);

        if (action === 'close') {
          handleCloseWindow();
          return;
        }

        // Save & New
        const destLabel =
          captureMode === 'append'
            ? `Appended to "${savedNote.title}"`
            : `Saved to ${selectedFolder || 'Inbox (Root)'}`;
        setStatusFeedback(destLabel);
        setTitleInput('');
        setBodyInput('');
        setTimeout(() => {
          setStatusFeedback(prev => (prev === destLabel ? null : prev));
        }, 3000);
        textareaRef.current?.focus();
      } catch (err) {
        setErrorFeedback(err instanceof Error ? err.message : 'Failed to save quick note.');
      } finally {
        setIsSaving(false);
      }
    },
    [
      bodyInput,
      titleInput,
      effectiveProfileId,
      captureMode,
      resolvedAppendTarget,
      selectedFolder,
      mode,
      onExternalNoteSaved,
      handleCloseWindow,
    ]
  );

  const handleTextareaKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleSave(e.shiftKey ? 'new' : 'close');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        handleBold();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCloseWindow();
      }
    },
    [handleSave, handleBold, handleCloseWindow]
  );

  const containerClass =
    mode === 'window'
      ? 'h-screen w-screen bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden select-none'
      : 'fixed bottom-5 right-5 z-[85] w-[420px] max-w-[calc(100vw-24px)] h-[360px] max-h-[calc(100vh-40px)] bg-zinc-950 border border-zinc-700/90 rounded-xl shadow-2xl text-zinc-100 flex flex-col overflow-hidden';

  return (
    <div
      role={mode === 'overlay' ? 'dialog' : undefined}
      aria-label="Quick Note Mini Window"
      className={containerClass}
    >
      {/* Top Header */}
      <div className="h-10 px-3 bg-zinc-900 border-b border-zinc-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-5 h-5 rounded bg-cyan-600 flex items-center justify-center text-white font-mono text-[11px] font-bold shrink-0">
            N
          </div>
          <span className="font-semibold text-xs text-white truncate">Quick Note</span>
          <span
            className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] text-zinc-300 shrink-0"
            title={`Active vault: ${activeProfile.name}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${profileColor.dotClass}`} />
            <span className="max-w-[75px] truncate">{activeProfile.name}</span>
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <div className="inline-flex items-center p-0.5 bg-zinc-950 border border-zinc-800 rounded-md text-[11px]">
            <button
              type="button"
              onClick={() => setCaptureMode('new')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                captureMode === 'new'
                  ? 'bg-cyan-600 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              New Note
            </button>
            <button
              type="button"
              onClick={() => setCaptureMode('append')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                captureMode === 'append'
                  ? 'bg-cyan-600 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Append
            </button>
          </div>

          <button
            type="button"
            onClick={handleToggleAlwaysOnTop}
            className={`p-1.5 rounded-md transition ${
              alwaysOnTop
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'
            }`}
            title={alwaysOnTop ? 'Always on Top: Enabled (click to unpin)' : 'Always on Top: Disabled (click to pin)'}
            aria-label="Toggle Always on Top"
          >
            {alwaysOnTop ? <Pin size={13} /> : <PinOff size={13} />}
          </button>

          {mode === 'window' && (
            <button
              type="button"
              onClick={() => void getElectronDesktopBridge()?.focusMainWindow?.()}
              className="p-1.5 rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
              title="Open Main NoteNotes Window"
              aria-label="Open Main Window"
            >
              <ExternalLink size={13} />
            </button>
          )}

          <button
            type="button"
            onClick={handleCloseWindow}
            className="p-1.5 rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
            title="Close (Esc)"
            aria-label="Close Quick Note"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Destination Notebook & Title / Append Target */}
      <div className="px-3 py-2 bg-zinc-900/50 border-b border-zinc-800/80 space-y-1.5 shrink-0">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0 flex items-center">
            <Folder size={13} className="absolute left-2.5 text-cyan-400 pointer-events-none" />
            <select
              value={selectedFolder}
              onChange={e => setSelectedFolder(e.target.value)}
              aria-label="Destination Notebook or Folder"
              className="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-8 pr-2.5 py-1 text-xs text-zinc-200 focus:outline-none focus:border-cyan-500 truncate"
            >
              <option value=""># Default / Inbox (Root)</option>
              {effectiveNotebooks.map(nb => (
                <option key={nb} value={nb}>
                  {nb}
                </option>
              ))}
            </select>
          </div>
        </div>

        {captureMode === 'new' ? (
          <input
            type="text"
            value={titleInput}
            onChange={e => setTitleInput(e.target.value)}
            onKeyDown={e => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSave(e.shiftKey ? 'new' : 'close');
              } else if (e.key === 'Escape') {
                e.preventDefault();
                handleCloseWindow();
              }
            }}
            placeholder={`Title (auto: Quick Note — ${formatQuickDateTime(Date.now())})`}
            className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
          />
        ) : resolvedAppendTarget ? (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-zinc-400 shrink-0">Append to:</span>
            <select
              value={resolvedAppendTarget.id}
              onChange={e => setAppendTargetNoteId(e.target.value)}
              aria-label="Target Note to Append"
              className="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-xs text-cyan-300 focus:outline-none focus:border-cyan-500 truncate"
            >
              {appendCandidates.map(n => (
                <option key={n.id} value={n.id}>
                  {n.title} {n.notebook ? `(${n.notebook})` : '(Root)'}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1">
            No active note found — saving will create a new note in {selectedFolder || 'Inbox'}.
          </div>
        )}
      </div>

      {/* Quick Formatting Bar */}
      <div className="px-3 py-1 bg-zinc-900/30 border-b border-zinc-800/70 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleBold}
            className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center gap-1 transition"
            title="Bold (Ctrl+B)"
          >
            <Bold size={12} />
          </button>
          <button
            type="button"
            onClick={handleBullet}
            className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center gap-1 transition"
            title="Bullet item"
          >
            <List size={12} />
          </button>
          <button
            type="button"
            onClick={handleTask}
            className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center gap-1 transition"
            title="Task checkbox (- [ ])"
          >
            <CheckSquare size={12} />
            <span className="text-[11px]">Task</span>
          </button>
          <button
            type="button"
            onClick={handleTimestamp}
            className="px-2 py-1 rounded hover:bg-zinc-800 text-cyan-300 hover:text-cyan-200 text-xs flex items-center gap-1 transition"
            title="Insert current timestamp [HH:MM]"
          >
            <Clock size={12} />
            <span className="text-[11px]">HH:MM</span>
          </button>
        </div>

        <span className="text-[10px] text-zinc-500 font-mono hidden sm:inline">
          Ctrl+Enter to save
        </span>
      </div>

      {/* Compact Markdown Editor */}
      <div className="flex-1 min-h-0 p-2.5 flex flex-col">
        <textarea
          ref={textareaRef}
          value={bodyInput}
          onChange={e => setBodyInput(e.target.value)}
          onKeyDown={handleTextareaKeyDown}
          spellCheck
          placeholder={
            captureMode === 'append'
              ? 'Capture lecture notes, timestamps, or tasks to append...'
              : 'Jot down a quick thought, snippet, or study note in Markdown...'
          }
          className="w-full h-full flex-1 resize-none bg-zinc-900/40 border border-zinc-800/80 rounded-lg p-2.5 text-xs leading-relaxed text-zinc-100 placeholder-zinc-500 font-mono focus:outline-none focus:border-cyan-500 select-text"
        />
      </div>

      {/* Footer Actions */}
      <div className="px-3 py-2 bg-zinc-900 border-t border-zinc-800 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0 flex-1 text-[11px]">
          {errorFeedback ? (
            <span className="text-red-400 truncate block">{errorFeedback}</span>
          ) : statusFeedback ? (
            <span className="text-emerald-400 flex items-center gap-1 truncate">
              <Check size={12} className="shrink-0" />
              <span className="truncate">{statusFeedback}</span>
            </span>
          ) : (
            <span className="text-zinc-500 flex items-center gap-1 truncate">
              <Sparkles size={11} className="text-cyan-400 shrink-0" />
              <span className="truncate">Saves directly to local vault</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSave('new')}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 text-xs font-medium flex items-center gap-1 transition"
            title="Save and clear for next capture (Ctrl+Shift+Enter)"
          >
            <Plus size={12} />
            <span>Save &amp; New</span>
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSave('close')}
            className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition"
            title="Save & Close (Ctrl+Enter)"
          >
            <Save size={12} />
            <span>{isSaving ? 'Saving...' : 'Save & Close'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
