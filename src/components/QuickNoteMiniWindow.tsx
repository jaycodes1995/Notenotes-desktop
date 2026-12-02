import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bold,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Edit3,
  ExternalLink,
  Eye,
  Folder,
  Italic,
  List,
  Minus,
  Pin,
  PinOff,
  Plus,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { CustomHotstring, HotstringMap, Note, ShortcutActionId, VaultProfile } from '../types/note';
import {
  getActiveProfile,
  getActiveProfileId,
  getProfileColorPreset,
  listProfiles,
} from '../services/profileManager';
import {
  addNotebookToProfile,
  closeProfileDatabase,
  loadProfileQuickNoteVault,
  openProfileDatabase,
  saveNoteToProfile,
} from '../services/localVault';
import { computeNoteContentHash } from '../services/duplicateScanner';
import {
  broadcastVaultExternalUpdate,
  getElectronDesktopBridge,
} from '../services/desktopTraySettings';
import {
  DEFAULT_CUSTOM_HOTSTRINGS,
  formatCurrentDateIso,
  formatCurrentTime24,
  getDefaultHotstringMap,
  readCachedCustomHotstrings,
  readCachedHotstrings,
  resolveDynamicHotstringReplacement,
} from '../services/shortcuts';
import { buildMarkdownTable, remarkJoplinExtensions } from '../services/markdownTools';

export interface QuickNoteMiniWindowProps {
  mode: 'window' | 'overlay';
  onClose?: () => void;
  // Optional live props in overlay mode (when rendered inside main App)
  activeProfileId?: string;
  notebooks?: string[];
  notes?: Note[];
  activeNote?: Note | null;
  selectedNotebook?: string | null;
  hotstrings?: HotstringMap;
  customHotstrings?: CustomHotstring[];
  onExternalNoteSaved?: (note: Note, profileId: string) => void;
  onExternalNotebookCreated?: (notebookPath: string, profileId: string) => void;
}

type CaptureMode = 'new' | 'append';
type QuickViewMode = 'edit' | 'preview';

interface HotstringExpansionCandidate {
  trigger: string;
  resolve: () => { text: string; selectOffset?: [number, number] };
}

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml);base64,/i;

function allowQuickPreviewUrlTransform(url: string): string {
  const trimmed = (url || '').trim();
  if (
    trimmed.startsWith('notenotes-img://') ||
    trimmed.startsWith('blob:') ||
    SAFE_IMAGE_DATA_URL_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return defaultUrlTransform(url);
}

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

function getBuiltinActionSnippet(id: ShortcutActionId): { text: string; selectOffset?: [number, number] } | null {
  switch (id) {
    case 'md.hr':
      return { text: '\n---\n' };
    case 'md.table':
      return { text: buildMarkdownTable(3, 3) };
    case 'md.timestamp':
      return { text: `${formatCurrentDateIso()} ${formatCurrentTime24()}` };
    case 'md.bold':
      return { text: '**bold**', selectOffset: [2, 6] };
    case 'md.italic':
      return { text: '*italic*', selectOffset: [1, 7] };
    case 'md.strikethrough':
      return { text: '~~strikethrough~~', selectOffset: [2, 15] };
    case 'md.highlight':
      return { text: '==highlight==', selectOffset: [2, 11] };
    case 'md.inlineCode':
      return { text: '`code`', selectOffset: [1, 5] };
    case 'md.codeBlock':
      return { text: '```\n\n```', selectOffset: [4, 4] };
    case 'md.h1':
      return { text: '# ' };
    case 'md.h2':
      return { text: '## ' };
    case 'md.h3':
      return { text: '### ' };
    case 'md.bulletList':
      return { text: '- ' };
    case 'md.orderedList':
      return { text: '1. ' };
    case 'md.checkbox':
      return { text: '- [ ] ' };
    case 'md.blockquote':
      return { text: '> ' };
    case 'md.link':
      return { text: '[link text](https://)', selectOffset: [1, 10] };
    case 'md.wikilink':
      return { text: '[[Note Title]]', selectOffset: [2, 12] };
    case 'md.callout':
      return { text: '> [!NOTE]\n> ' };
    case 'md.toc':
      return { text: '[TOC]\n' };
    default:
      return null;
  }
}

export const QuickNoteMiniWindow: React.FC<QuickNoteMiniWindowProps> = ({
  mode,
  onClose,
  activeProfileId: propProfileId,
  notebooks: propNotebooks,
  notes: propNotes,
  activeNote: propActiveNote,
  selectedNotebook: propSelectedNotebook,
  hotstrings: propHotstrings,
  customHotstrings: propCustomHotstrings,
  onExternalNoteSaved,
  onExternalNotebookCreated,
}) => {
  const [profilesList, setProfilesList] = useState<VaultProfile[]>(() => listProfiles());
  const [targetProfileId, setTargetProfileId] = useState<string>(() => propProfileId || getActiveProfileId());
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState<boolean>(false);
  const [isLoadingProfileVault, setIsLoadingProfileVault] = useState<boolean>(false);
  const [loadedNotebooks, setLoadedNotebooks] = useState<string[]>([]);
  const [loadedNotes, setLoadedNotes] = useState<Note[]>([]);
  const [loadedActiveNoteId, setLoadedActiveNoteId] = useState<string>('');
  const [standaloneHotstrings, setStandaloneHotstrings] = useState<HotstringMap>(() => readCachedHotstrings());
  const [standaloneCustomHotstrings, setStandaloneCustomHotstrings] = useState<CustomHotstring[]>(() =>
    readCachedCustomHotstrings()
  );

  const mainActiveProfileId = propProfileId || getActiveProfileId();
  const effectiveProfileId = targetProfileId;
  const activeProfile = useMemo(() => {
    return profilesList.find(p => p.id === effectiveProfileId) || getActiveProfile();
  }, [profilesList, effectiveProfileId]);
  const profileColor = getProfileColorPreset(activeProfile.color);

  const usingMainLiveProps =
    mode === 'overlay' && Boolean(propProfileId) && targetProfileId === propProfileId;

  const effectiveNotes = usingMainLiveProps && propNotes ? propNotes : loadedNotes;
  const effectiveNotebooks = useMemo(() => {
    if (usingMainLiveProps && propNotebooks) return propNotebooks;
    const raw: string[] = [...loadedNotebooks];
    for (const n of loadedNotes) {
      if (!n.trash && n.notebook) raw.push(n.notebook);
    }
    return expandNotebookHierarchy(raw);
  }, [usingMainLiveProps, propNotebooks, loadedNotebooks, loadedNotes]);

  const effectiveActiveNote = useMemo(() => {
    if (usingMainLiveProps && propActiveNote !== undefined) return propActiveNote;
    const activeNotes = loadedNotes.filter(n => !n.trash);
    return (
      activeNotes.find(n => n.id === loadedActiveNoteId) ||
      [...activeNotes].sort((a, b) => b.updatedAt - a.updatedAt)[0] ||
      null
    );
  }, [usingMainLiveProps, propActiveNote, loadedNotes, loadedActiveNoteId]);

  const effectiveHotstrings = propHotstrings || standaloneHotstrings;
  const effectiveCustomHotstrings = propCustomHotstrings || standaloneCustomHotstrings;

  const hotstringCandidates = useMemo<HotstringExpansionCandidate[]>(() => {
    const map = new Map<string, HotstringExpansionCandidate>();

    // Always ensure baseline system hotstrings (;l;, ;hr;, ;meet;, ;tbl;, ;date;, ;time;) exist by default
    const baseDefaults = getDefaultHotstringMap();
    const mergedBuiltins: HotstringMap = { ...baseDefaults, ...effectiveHotstrings };

    for (const [id, rawTrigger] of Object.entries(mergedBuiltins) as [ShortcutActionId, string][]) {
      const trigger = (rawTrigger || '').trim();
      if (trigger.length < 2) continue;
      if (getBuiltinActionSnippet(id)) {
        map.set(trigger, {
          trigger,
          resolve: () => getBuiltinActionSnippet(id) || { text: '' },
        });
      }
    }

    // Seed default custom hotstrings if their triggers aren't overridden
    for (const item of DEFAULT_CUSTOM_HOTSTRINGS) {
      const trigger = item.trigger.trim();
      if (trigger.length >= 2 && !map.has(trigger)) {
        map.set(trigger, {
          trigger,
          resolve: () => ({ text: resolveDynamicHotstringReplacement(item.replacement) }),
        });
      }
    }

    // User's saved custom hotstrings override matching triggers cleanly
    for (const item of effectiveCustomHotstrings) {
      const trigger = (item.trigger || '').trim();
      if (trigger.length < 2) continue;
      map.set(trigger, {
        trigger,
        resolve: () => ({ text: resolveDynamicHotstringReplacement(item.replacement) }),
      });
    }

    // Guarantee ;l; -> "\n---\n" by default unless reassigned
    if (!map.has(';l;')) {
      map.set(';l;', {
        trigger: ';l;',
        resolve: () => ({ text: '\n---\n' }),
      });
    }

    return Array.from(map.values()).sort((a, b) => b.trigger.length - a.trigger.length);
  }, [effectiveHotstrings, effectiveCustomHotstrings]);

  const [captureMode, setCaptureMode] = useState<CaptureMode>('new');
  const [viewMode, setViewMode] = useState<QuickViewMode>('edit');
  const [selectedFolder, setSelectedFolder] = useState<string>(
    () => propSelectedNotebook || propActiveNote?.notebook || ''
  );
  const [extraNotebooks, setExtraNotebooks] = useState<string[]>([]);
  const [isCreatingSubfolder, setIsCreatingSubfolder] = useState<boolean>(false);
  const [newSubfolderName, setNewSubfolderName] = useState<string>('');
  const [appendTargetNoteId, setAppendTargetNoteId] = useState<string>('');
  const [titleInput, setTitleInput] = useState<string>('');
  const [bodyInput, setBodyInput] = useState<string>('');
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [errorFeedback, setErrorFeedback] = useState<string | null>(null);

  const allNotebooks = useMemo(() => {
    const set = new Set<string>([...effectiveNotebooks, ...extraNotebooks]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [effectiveNotebooks, extraNotebooks]);

  const segments = useMemo(() => {
    return selectedFolder ? selectedFolder.split('/').map(s => s.trim()).filter(Boolean) : [];
  }, [selectedFolder]);

  const topLevelFolders = useMemo(() => {
    return allNotebooks.filter(nb => !nb.includes('/'));
  }, [allNotebooks]);

  const [activeBreadcrumbPath, setActiveBreadcrumbPath] = useState<string | null>(null);

  const getDirectChildren = useCallback(
    (parentPath: string): string[] => {
      const topFolders = allNotebooks.filter(nb => !nb.includes('/'));
      if (!parentPath) return topFolders;
      const prefix = `${parentPath}/`;
      return allNotebooks.filter(nb => {
        if (!nb.startsWith(prefix)) return false;
        const rem = nb.slice(prefix.length);
        return !rem.includes('/');
      });
    },
    [allNotebooks]
  );

  const breadcrumbItems = useMemo(() => {
    const items: { label: string; path: string }[] = [{ label: 'Root / Inbox', path: '' }];
    const parts = selectedFolder ? selectedFolder.split('/').map(s => s.trim()).filter(Boolean) : [];
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [selectedFolder]);

  const handleCreateSubfolder = useCallback(async () => {
    const cleanName = newSubfolderName.trim().replace(/\//g, '');
    if (!cleanName) return;
    const targetPath = activeBreadcrumbPath !== null ? activeBreadcrumbPath : selectedFolder;
    const nextPath = targetPath ? `${targetPath}/${cleanName}` : cleanName;
    setExtraNotebooks(prev => (prev.includes(nextPath) ? prev : [...prev, nextPath]));
    setSelectedFolder(nextPath);
    setIsCreatingSubfolder(false);
    setNewSubfolderName('');
    setActiveBreadcrumbPath(nextPath);

    try {
      const updatedNbs = await addNotebookToProfile(effectiveProfileId, nextPath);
      if (updatedNbs.length > 0) {
        setLoadedNotebooks(updatedNbs);
      }
      onExternalNotebookCreated?.(nextPath, effectiveProfileId);
    } catch (err) {
      console.warn('Could not persist new Quick Note subfolder:', err);
    }
  }, [newSubfolderName, activeBreadcrumbPath, selectedFolder, effectiveProfileId, onExternalNotebookCreated]);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const initializedFolderRef = useRef<boolean>(false);
  const hasManualProfileSwitchRef = useRef<boolean>(false);
  const isComposingRef = useRef<boolean>(false);
  const prevBodyRef = useRef<string>('');
  const loadGenRef = useRef<number>(0);

  const loadTargetProfileVault = useCallback(
    async (pid: string, options?: { syncInitialFolder?: boolean }) => {
      const gen = ++loadGenRef.current;
      setIsLoadingProfileVault(true);
      try {
        const data = await loadProfileQuickNoteVault(pid);
        if (loadGenRef.current !== gen) return;

        setLoadedNotes(data.notes);
        setLoadedNotebooks(data.customNotebooks);
        if (data.activeNoteId) {
          setLoadedActiveNoteId(data.activeNoteId);
        } else {
          setLoadedActiveNoteId('');
        }

        if (mode === 'window') {
          if (data.editorPrefs?.theme) {
            document.documentElement.setAttribute('data-theme', data.editorPrefs.theme);
          }
          setStandaloneHotstrings(
            data.hotstrings
              ? { ...getDefaultHotstringMap(), ...data.hotstrings }
              : readCachedHotstrings()
          );
          setStandaloneCustomHotstrings(
            data.customHotstrings ?? readCachedCustomHotstrings()
          );
        }

        if (options?.syncInitialFolder && !initializedFolderRef.current) {
          const activeFromCache = data.notes.find(n => !n.trash && n.id === data.activeNoteId);
          if (activeFromCache?.notebook) {
            setSelectedFolder(activeFromCache.notebook);
          }
          initializedFolderRef.current = true;
        }
      } catch (err) {
        console.warn(`Failed to load Quick Note vault for profile "${pid}":`, err);
      } finally {
        if (loadGenRef.current === gen) {
          setIsLoadingProfileVault(false);
        }
      }
    },
    [mode]
  );

  const handleSelectTargetProfile = useCallback(
    async (nextProfileId: string) => {
      setIsProfileMenuOpen(false);
      if (nextProfileId === targetProfileId) return;

      hasManualProfileSwitchRef.current = true;
      setTargetProfileId(nextProfileId);
      setSelectedFolder('');
      setActiveBreadcrumbPath(null);
      setIsCreatingSubfolder(false);
      setNewSubfolderName('');
      setExtraNotebooks([]);
      setAppendTargetNoteId('');
      setErrorFeedback(null);
      setStatusFeedback(null);

      await loadTargetProfileVault(nextProfileId);
    },
    [targetProfileId, loadTargetProfileVault]
  );

  // Sync registered profile list whenever profiles change
  useEffect(() => {
    const syncProfiles = () => setProfilesList(listProfiles());
    window.addEventListener('notenotes:profiles-changed', syncProfiles);
    return () => window.removeEventListener('notenotes:profiles-changed', syncProfiles);
  }, []);

  // Close profile dropdown on outside click or Escape
  useEffect(() => {
    if (!isProfileMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setIsProfileMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setIsProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEsc, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEsc, true);
    };
  }, [isProfileMenuOpen]);

  // Initial vault load
  useEffect(() => {
    void loadTargetProfileVault(targetProfileId, {
      syncInitialFolder: mode === 'window' && !hasManualProfileSwitchRef.current,
    });
  }, [targetProfileId, loadTargetProfileVault, mode]);

  useEffect(() => {
    if (mode !== 'window') return;
    const api = getElectronDesktopBridge();
    const refreshOnFocus = () => {
      setProfilesList(listProfiles());
      const pid = hasManualProfileSwitchRef.current ? targetProfileId : getActiveProfileId();
      if (!hasManualProfileSwitchRef.current && pid !== targetProfileId) {
        setTargetProfileId(pid);
      } else {
        void loadTargetProfileVault(pid);
      }
    };
    const unsubFocus = api?.onQuickNoteFocus?.(() => {
      hasManualProfileSwitchRef.current = false;
      setIsProfileMenuOpen(false);
      refreshOnFocus();
      setTimeout(() => textareaRef.current?.focus(), 40);
    });
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      unsubFocus?.();
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [mode, targetProfileId, loadTargetProfileVault]);

  useEffect(() => {
    if (viewMode === 'edit') {
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 30);
    }
  }, [viewMode]);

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
    hasManualProfileSwitchRef.current = false;
    setIsProfileMenuOpen(false);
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

  const updateBodyAndSelection = useCallback(
    (nextVal: string, selStart: number, selEnd = selStart) => {
      prevBodyRef.current = nextVal;
      setBodyInput(nextVal);
      if (viewMode !== 'edit') setViewMode('edit');
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(selStart, selEnd);
      });
    },
    [viewMode]
  );

  const wrapSelectionWithMarkers = useCallback(
    (prefix: string, suffix: string, placeholder: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? bodyInput.length;
      const end = el?.selectionEnd ?? bodyInput.length;

      // Toggle off if already wrapped around selection
      const before = bodyInput.slice(Math.max(0, start - prefix.length), start);
      const after = bodyInput.slice(end, Math.min(bodyInput.length, end + suffix.length));
      if (
        before === prefix &&
        after === suffix &&
        !(prefix === '*' && bodyInput.slice(Math.max(0, start - 2), start) === '**')
      ) {
        const unwrapped =
          bodyInput.slice(0, start - prefix.length) +
          bodyInput.slice(start, end) +
          bodyInput.slice(end + suffix.length);
        updateBodyAndSelection(
          unwrapped,
          start - prefix.length,
          end - prefix.length
        );
        return;
      }

      const selected = bodyInput.slice(start, end);
      const inner = selected || placeholder;
      const inserted = `${prefix}${inner}${suffix}`;
      const nextVal = bodyInput.slice(0, start) + inserted + bodyInput.slice(end);
      updateBodyAndSelection(
        nextVal,
        start + prefix.length,
        start + prefix.length + inner.length
      );
    },
    [bodyInput, updateBodyAndSelection]
  );

  const toggleLineListPrefix = useCallback(
    (kind: 'bullet' | 'task') => {
      const el = textareaRef.current;
      const selStart = el?.selectionStart ?? bodyInput.length;
      const selEnd = el?.selectionEnd ?? bodyInput.length;

      const blockStart = bodyInput.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
      const nextNewline = bodyInput.indexOf('\n', selEnd);
      const blockEnd = nextNewline === -1 ? bodyInput.length : nextNewline;

      const segment = bodyInput.slice(blockStart, blockEnd);
      const lines = segment.split('\n');
      let cursorDelta = 0;

      const updatedLines = lines.map((line, idx) => {
        const taskMatch = line.match(/^(\s*)([-*+]\s+\[[ xX]\]\s+)(.*)$/);
        const bulletMatch = !taskMatch ? line.match(/^(\s*)([-*+]\s+)(.*)$/) : null;
        const orderedMatch = !taskMatch && !bulletMatch ? line.match(/^(\s*)(\d+[.)]\s+)(.*)$/) : null;
        const indentOnly = line.match(/^(\s*)/)?.[1] ?? '';

        const existingPrefixLen = taskMatch
          ? taskMatch[1].length + taskMatch[2].length
          : bulletMatch
          ? bulletMatch[1].length + bulletMatch[2].length
          : orderedMatch
          ? orderedMatch[1].length + orderedMatch[2].length
          : indentOnly.length;

        let nextLine: string;
        if (kind === 'bullet') {
          if (bulletMatch) {
            nextLine = `${bulletMatch[1]}${bulletMatch[3]}`;
          } else {
            nextLine = `${indentOnly}- ${line.slice(existingPrefixLen)}`;
          }
        } else {
          if (taskMatch) {
            nextLine = `${taskMatch[1]}${taskMatch[3]}`;
          } else {
            nextLine = `${indentOnly}- [ ] ${line.slice(existingPrefixLen)}`;
          }
        }

        if (idx === lines.length - 1) {
          cursorDelta = nextLine.length - line.length;
        }
        return nextLine;
      });

      const replacedSegment = updatedLines.join('\n');
      const nextVal = bodyInput.slice(0, blockStart) + replacedSegment + bodyInput.slice(blockEnd);
      const nextCursor = Math.max(blockStart, selEnd + cursorDelta);
      updateBodyAndSelection(nextVal, selStart === selEnd ? nextCursor : blockStart, selStart === selEnd ? nextCursor : blockStart + replacedSegment.length);
    },
    [bodyInput, updateBodyAndSelection]
  );

  const insertSnippetAtCursor = useCallback(
    (snippet: string, selectRange?: [number, number]) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? bodyInput.length;
      const end = el?.selectionEnd ?? bodyInput.length;
      const nextVal = bodyInput.slice(0, start) + snippet + bodyInput.slice(end);
      if (selectRange) {
        updateBodyAndSelection(nextVal, start + selectRange[0], start + selectRange[1]);
      } else {
        const pos = start + snippet.length;
        updateBodyAndSelection(nextVal, pos, pos);
      }
    },
    [bodyInput, updateBodyAndSelection]
  );

  const handleBold = useCallback(() => {
    wrapSelectionWithMarkers('**', '**', 'bold');
  }, [wrapSelectionWithMarkers]);

  const handleItalic = useCallback(() => {
    wrapSelectionWithMarkers('*', '*', 'italic');
  }, [wrapSelectionWithMarkers]);

  const handleInsertLink = useCallback(() => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? bodyInput.length;
    const end = el?.selectionEnd ?? bodyInput.length;
    const selected = bodyInput.slice(start, end);
    if (selected) {
      const snippet = `[${selected}](https://)`;
      const nextVal = bodyInput.slice(0, start) + snippet + bodyInput.slice(end);
      updateBodyAndSelection(nextVal, start + selected.length + 3, start + snippet.length - 1);
    } else {
      const snippet = `[link text](https://)`;
      const nextVal = bodyInput.slice(0, start) + snippet + bodyInput.slice(end);
      updateBodyAndSelection(nextVal, start + 1, start + 10);
    }
  }, [bodyInput, updateBodyAndSelection]);

  const handleBullet = useCallback(() => {
    toggleLineListPrefix('bullet');
  }, [toggleLineListPrefix]);

  const handleTask = useCallback(() => {
    toggleLineListPrefix('task');
  }, [toggleLineListPrefix]);

  const handleDivider = useCallback(() => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? bodyInput.length;
    const lineStart = bodyInput.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const beforeOnLine = bodyInput.slice(lineStart, start);
    const snippet = beforeOnLine.trim().length > 0 ? '\n---\n' : '---\n';
    insertSnippetAtCursor(snippet);
  }, [bodyInput, insertSnippetAtCursor]);

  const handleTimestamp = useCallback(() => {
    insertSnippetAtCursor(formatStudyTimestamp(Date.now()));
  }, [insertSnippetAtCursor]);

  const handleBodyChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const nextVal = e.target.value;
      const el = e.target;
      const nativeEvt = e.nativeEvent as InputEvent | undefined;
      const inputType = nativeEvt?.inputType || '';
      const isDeletion =
        inputType.startsWith('delete') ||
        inputType === 'historyUndo' ||
        inputType === 'historyRedo' ||
        (!inputType && nextVal.length < prevBodyRef.current.length);

      if (
        !isComposingRef.current &&
        !isDeletion &&
        el.selectionStart !== null &&
        el.selectionStart === el.selectionEnd
      ) {
        const cursor = el.selectionStart;
        const beforeCursor = nextVal.slice(0, cursor);
        if (beforeCursor.length >= 2) {
          const matched = hotstringCandidates.find(c => beforeCursor.endsWith(c.trigger));
          if (matched) {
            const { text: expandedText, selectOffset } = matched.resolve();
            const triggerStart = cursor - matched.trigger.length;
            const replaced =
              nextVal.slice(0, triggerStart) + expandedText + nextVal.slice(cursor);
            const nextSelStart = selectOffset
              ? triggerStart + selectOffset[0]
              : triggerStart + expandedText.length;
            const nextSelEnd = selectOffset
              ? triggerStart + selectOffset[1]
              : triggerStart + expandedText.length;

            prevBodyRef.current = replaced;
            setBodyInput(replaced);
            requestAnimationFrame(() => {
              const target = textareaRef.current;
              if (!target) return;
              target.setSelectionRange(nextSelStart, nextSelEnd);
            });
            return;
          }
        }
      }

      prevBodyRef.current = nextVal;
      setBodyInput(nextVal);
    },
    [hotstringCandidates]
  );

  const handleSave = useCallback(
    async (action: 'close' | 'new') => {
      const trimmedBody = bodyInput.trimEnd();
      const trimmedTitle = titleInput.trim();
      if (!trimmedBody && !trimmedTitle) {
        setErrorFeedback('Type a quick note or title first.');
        setViewMode('edit');
        setTimeout(() => textareaRef.current?.focus(), 20);
        return;
      }

      setIsSaving(true);
      setErrorFeedback(null);

      try {
        const now = Date.now();
        const pid = effectiveProfileId;
        let savedNote: Note;

        if (captureMode === 'append' && resolvedAppendTarget) {
          let freshTarget = resolvedAppendTarget;
          const db = await openProfileDatabase(pid);
          try {
            const dbNote = await db.get('notes', resolvedAppendTarget.id);
            if (dbNote) freshTarget = dbNote;
          } finally {
            closeProfileDatabase(db);
          }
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

        const result = await saveNoteToProfile(pid, savedNote);
        setLoadedNotes(result.allNotes);
        setLoadedNotebooks(result.customNotebooks);
        setLoadedActiveNoteId(savedNote.id);
        setProfilesList(listProfiles());

        broadcastVaultExternalUpdate({ note: savedNote, profileId: pid });
        onExternalNoteSaved?.(savedNote, pid);

        if (action === 'close') {
          handleCloseWindow();
          return;
        }

        const destLabel =
          captureMode === 'append'
            ? `Appended to "${savedNote.title}" (${activeProfile.name})`
            : `Saved to ${activeProfile.name} › ${selectedFolder || 'Inbox (Root)'}`;
        setStatusFeedback(destLabel);
        setTitleInput('');
        prevBodyRef.current = '';
        setBodyInput('');
        setViewMode('edit');
        setTimeout(() => {
          setStatusFeedback(prev => (prev === destLabel ? null : prev));
        }, 3000);
        setTimeout(() => textareaRef.current?.focus(), 20);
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
      activeProfile.name,
      captureMode,
      resolvedAppendTarget,
      selectedFolder,
      onExternalNoteSaved,
      handleCloseWindow,
    ]
  );

  const handleTextareaKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key === 'Enter') {
        e.preventDefault();
        void handleSave(e.shiftKey ? 'new' : 'close');
        return;
      }

      if (mod && !e.shiftKey && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'b') {
          e.preventDefault();
          handleBold();
          return;
        }
        if (lower === 'i') {
          e.preventDefault();
          handleItalic();
          return;
        }
        if (lower === 'k') {
          e.preventDefault();
          handleInsertLink();
          return;
        }
      }

      if (mod && e.shiftKey && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'l') {
          e.preventDefault();
          handleBullet();
          return;
        }
        if (lower === 'x') {
          e.preventDefault();
          handleTask();
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          handleDivider();
          return;
        }
      }

      // Smart List Continuation on Enter
      if (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey && !isComposingRef.current) {
        const el = e.currentTarget;
        const selStart = el.selectionStart ?? bodyInput.length;
        const selEnd = el.selectionEnd ?? bodyInput.length;
        if (selStart === selEnd) {
          const lineStart = bodyInput.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
          const nextNl = bodyInput.indexOf('\n', selStart);
          const lineEnd = nextNl === -1 ? bodyInput.length : nextNl;
          const lineText = bodyInput.slice(lineStart, lineEnd);
          const cursorCol = selStart - lineStart;

          // 1. Task checkbox
          const taskMatch = lineText.match(/^(\s*)([-*+])\s+\[([ xX])\](?:\s+(.*))?$/);
          if (taskMatch) {
            const indent = taskMatch[1];
            const marker = taskMatch[2];
            const itemBody = taskMatch[4] ?? '';
            const prefixMatch = lineText.match(/^(\s*[-*+]\s+\[[ xX]\]\s*)/);
            const prefixLen = prefixMatch ? prefixMatch[1].length : lineText.length;
            if (cursorCol >= prefixLen || itemBody.trim() === '') {
              e.preventDefault();
              if (itemBody.trim() === '') {
                const nextVal = bodyInput.slice(0, lineStart) + bodyInput.slice(lineEnd);
                updateBodyAndSelection(nextVal, lineStart, lineStart);
              } else {
                const insertStr = `\n${indent}${marker} [ ] `;
                const nextVal = bodyInput.slice(0, selStart) + insertStr + bodyInput.slice(selEnd);
                const nextPos = selStart + insertStr.length;
                updateBodyAndSelection(nextVal, nextPos, nextPos);
              }
              return;
            }
          }

          // 2. Unordered bullet
          const bulletMatch = lineText.match(/^(\s*)([-*+])(\s+)(.*)$/);
          if (bulletMatch) {
            const indent = bulletMatch[1];
            const marker = bulletMatch[2];
            const prefixLen = indent.length + marker.length + bulletMatch[3].length;
            const itemBody = bulletMatch[4];
            if (cursorCol >= prefixLen || itemBody.trim() === '') {
              e.preventDefault();
              if (itemBody.trim() === '') {
                const nextVal = bodyInput.slice(0, lineStart) + bodyInput.slice(lineEnd);
                updateBodyAndSelection(nextVal, lineStart, lineStart);
              } else {
                const insertStr = `\n${indent}${marker} `;
                const nextVal = bodyInput.slice(0, selStart) + insertStr + bodyInput.slice(selEnd);
                const nextPos = selStart + insertStr.length;
                updateBodyAndSelection(nextVal, nextPos, nextPos);
              }
              return;
            }
          }

          // 3. Ordered list
          const orderedMatch = lineText.match(/^(\s*)(\d+)([.)])(\s+)(.*)$/);
          if (orderedMatch) {
            const indent = orderedMatch[1];
            const num = parseInt(orderedMatch[2], 10);
            const punct = orderedMatch[3];
            const prefixLen = indent.length + orderedMatch[2].length + punct.length + orderedMatch[4].length;
            const itemBody = orderedMatch[5];
            if (cursorCol >= prefixLen || itemBody.trim() === '') {
              e.preventDefault();
              if (itemBody.trim() === '') {
                const nextVal = bodyInput.slice(0, lineStart) + bodyInput.slice(lineEnd);
                updateBodyAndSelection(nextVal, lineStart, lineStart);
              } else {
                const insertStr = `\n${indent}${num + 1}${punct} `;
                const nextVal = bodyInput.slice(0, selStart) + insertStr + bodyInput.slice(selEnd);
                const nextPos = selStart + insertStr.length;
                updateBodyAndSelection(nextVal, nextPos, nextPos);
              }
              return;
            }
          }
        }
      }

      // Tab / Shift+Tab line indentation
      if (e.key === 'Tab' && !mod && !e.altKey) {
        e.preventDefault();
        const el = e.currentTarget;
        const selStart = el.selectionStart ?? bodyInput.length;
        const selEnd = el.selectionEnd ?? bodyInput.length;
        const blockStart = bodyInput.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
        const nextNl = bodyInput.indexOf('\n', selEnd);
        const blockEnd = nextNl === -1 ? bodyInput.length : nextNl;
        const segment = bodyInput.slice(blockStart, blockEnd);
        const lines = segment.split('\n');

        let firstDelta = 0;
        let totalDelta = 0;
        const nextLines = lines.map((line, idx) => {
          if (e.shiftKey) {
            const m = line.match(/^(\t| {1,2})/);
            if (m) {
              if (idx === 0) firstDelta = -m[0].length;
              totalDelta -= m[0].length;
              return line.slice(m[0].length);
            }
            return line;
          }
          if (idx === 0) firstDelta = 2;
          totalDelta += 2;
          return `  ${line}`;
        });

        const nextSegment = nextLines.join('\n');
        const nextVal = bodyInput.slice(0, blockStart) + nextSegment + bodyInput.slice(blockEnd);
        updateBodyAndSelection(
          nextVal,
          Math.max(blockStart, selStart + firstDelta),
          Math.max(blockStart, selEnd + totalDelta)
        );
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        handleCloseWindow();
      }
    },
    [
      bodyInput,
      handleSave,
      handleBold,
      handleItalic,
      handleInsertLink,
      handleBullet,
      handleTask,
      handleDivider,
      handleCloseWindow,
      updateBodyAndSelection,
    ]
  );

  const togglePreviewTaskCheckbox = useCallback(
    (targetIdx: number) => {
      const lines = bodyInput.split('\n');
      let seen = 0;
      for (let i = 0; i < lines.length; i++) {
        if (/^\s*[-*+]\s+\[[ xX]\]/.test(lines[i])) {
          if (seen === targetIdx) {
            lines[i] = /^\s*[-*+]\s+\[[xX]\]/.test(lines[i])
              ? lines[i].replace(/\[[xX]\]/, '[ ]')
              : lines[i].replace(/\[ \]/, '[x]');
            const nextVal = lines.join('\n');
            prevBodyRef.current = nextVal;
            setBodyInput(nextVal);
            break;
          }
          seen++;
        }
      }
    },
    [bodyInput]
  );

  const containerClass =
    mode === 'window'
      ? 'h-screen w-screen bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden select-none'
      : 'fixed bottom-5 right-5 z-[85] w-[440px] max-w-[calc(100vw-24px)] h-[380px] max-h-[calc(100vh-40px)] bg-zinc-950 border border-zinc-700/90 rounded-xl shadow-2xl text-zinc-100 flex flex-col overflow-hidden';

  let checkboxRenderIdx = 0;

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
          <div ref={profileMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setProfilesList(listProfiles());
                setIsProfileMenuOpen(prev => !prev);
              }}
              aria-haspopup="listbox"
              aria-expanded={isProfileMenuOpen}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700/80 text-[11px] text-zinc-200 transition shrink-0"
              title={`Destination vault: ${activeProfile.name} (${activeProfile.slug}) — Click to switch`}
            >
              <span className={`w-2 h-2 rounded-full shrink-0 ${profileColor.dotClass}`} />
              <span className="max-w-[100px] truncate font-medium">{activeProfile.name}</span>
              <ChevronDown
                size={11}
                className={`text-zinc-400 transition-transform ${isProfileMenuOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {isProfileMenuOpen && (
              <div
                role="listbox"
                aria-label="Quick Note Destination Profile"
                className="absolute left-0 top-full mt-1.5 w-60 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl py-1 z-50"
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 border-b border-zinc-800">
                  Save Quick Note Into Vault
                </div>
                <div className="max-h-56 overflow-y-auto py-1">
                  {profilesList.map(p => {
                    const pColor = getProfileColorPreset(p.color);
                    const isSelected = p.id === activeProfile.id;
                    const isMainActive = p.id === mainActiveProfileId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => void handleSelectTargetProfile(p.id)}
                        className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 text-xs transition ${
                          isSelected
                            ? 'bg-cyan-600/20 text-cyan-200'
                            : 'text-zinc-200 hover:bg-zinc-800'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${pColor.dotClass}`} />
                          <div className="min-w-0">
                            <div className="font-medium truncate flex items-center gap-1.5">
                              <span className="truncate">{p.name}</span>
                              {isMainActive && (
                                <span className="text-[9px] px-1 rounded bg-zinc-800 border border-zinc-700 text-zinc-400 shrink-0">
                                  Main
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-500 truncate">
                              {p.slug}
                            </div>
                          </div>
                        </div>
                        {isSelected && <Check size={13} className="text-cyan-400 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          {isLoadingProfileVault && (
            <span className="text-[10px] text-cyan-400 animate-pulse shrink-0">Loading…</span>
          )}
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
      <div className="px-3 py-2 bg-zinc-900/50 border-b border-zinc-800/80 space-y-2 shrink-0">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-300 font-medium overflow-x-auto min-w-0">
              <Folder size={13} className="text-cyan-400 shrink-0" />
              <span className="text-zinc-400">Destination:</span>
              <span className="text-cyan-300 font-mono truncate">
                {selectedFolder ? selectedFolder.replace(/\//g, ' › ') : 'Inbox (Root)'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsCreatingSubfolder(prev => !prev)}
              className="px-2 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-cyan-300 hover:text-white rounded text-[11px] flex items-center gap-1 transition shrink-0"
              title="Create new subfolder inside current selection"
            >
              <Plus size={12} /> New Subfolder
            </button>
          </div>

          {isCreatingSubfolder && activeBreadcrumbPath === null && (
            <div className="bg-zinc-950 border border-cyan-500/40 rounded-lg p-2 space-y-2">
              <div className="text-[11px] text-zinc-300 font-medium">
                Create Subfolder inside <code className="text-cyan-300">{selectedFolder || 'Root'}</code> ({activeProfile.name}):
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  placeholder="Subfolder name..."
                  value={newSubfolderName}
                  onChange={e => setNewSubfolderName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateSubfolder();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setIsCreatingSubfolder(false);
                      setNewSubfolderName('');
                    }
                  }}
                  className="flex-1 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
                />
                <button
                  type="button"
                  onClick={() => void handleCreateSubfolder()}
                  disabled={!newSubfolderName.trim()}
                  className="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded text-xs font-semibold transition"
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsCreatingSubfolder(false);
                    setNewSubfolderName('');
                  }}
                  className="px-2 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded text-xs transition"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="space-y-1">
            <div className="flex items-center gap-1 text-[11px] text-zinc-300 font-medium overflow-x-auto min-w-0 py-0.5">
              <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
                {breadcrumbItems.map((item, idx) => (
                  <React.Fragment key={item.path || 'root'}>
                    {idx > 0 && <span className="text-zinc-600 shrink-0">›</span>}
                    <button
                      type="button"
                      onClick={() => setActiveBreadcrumbPath(activeBreadcrumbPath === item.path ? null : item.path)}
                      className={`px-2 py-1 rounded text-xs font-mono transition flex items-center gap-1 shrink-0 ${
                        selectedFolder === item.path
                          ? 'bg-cyan-500/20 text-cyan-300 font-semibold border border-cyan-500/40'
                          : 'bg-zinc-950 hover:bg-zinc-800 text-zinc-200 border border-zinc-800'
                      }`}
                    >
                      <span className="truncate max-w-[120px]">{item.label}</span>
                      <ChevronRight size={11} className="text-zinc-500 shrink-0" />
                    </button>
                  </React.Fragment>
                ))}
              </div>
            </div>

            {/* Popover list for activeBreadcrumbPath */}
            {activeBreadcrumbPath !== null && (
              <div className="bg-zinc-950 border border-cyan-500/40 rounded-lg p-2.5 space-y-2 shadow-2xl z-20 mt-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] border-b border-zinc-800 pb-1.5">
                  <span className="font-semibold text-cyan-300 truncate">
                    Subfolders of: {activeBreadcrumbPath || 'Root / Inbox'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveBreadcrumbPath(null)}
                    className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white"
                  >
                    <X size={12} />
                  </button>
                </div>

                <div className="space-y-1 max-h-44 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFolder(activeBreadcrumbPath);
                      setActiveBreadcrumbPath(null);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition flex items-center gap-1.5 ${
                      selectedFolder === activeBreadcrumbPath
                        ? 'bg-cyan-600 text-white font-semibold'
                        : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <Folder size={13} className="text-cyan-400 shrink-0" />
                    <span className="truncate">Save directly in &ldquo;{activeBreadcrumbPath.split('/').pop() || 'Root'}&rdquo;</span>
                  </button>

                  {getDirectChildren(activeBreadcrumbPath).map(childPath => {
                    const folderName = childPath.split('/').pop() || childPath;
                    const isSelected = selectedFolder === childPath || selectedFolder.startsWith(`${childPath}/`);
                    return (
                      <button
                        key={childPath}
                        type="button"
                        onClick={() => {
                          setSelectedFolder(childPath);
                          setActiveBreadcrumbPath(childPath);
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition flex items-center justify-between gap-2 ${
                          selectedFolder === childPath
                            ? 'bg-cyan-600 text-white font-semibold'
                            : isSelected
                            ? 'bg-cyan-500/15 text-cyan-200'
                            : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-300'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <Folder size={13} className="text-cyan-400 shrink-0" />
                          <span className="truncate">{folderName}</span>
                        </span>
                        <ChevronRight size={13} className="text-zinc-500 shrink-0" />
                      </button>
                    );
                  })}

                  {getDirectChildren(activeBreadcrumbPath).length === 0 && (
                    <div className="text-[11px] text-zinc-500 px-2.5 py-1.5 italic">
                      No subfolders here. Click above to save directly.
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-zinc-800 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreatingSubfolder(true);
                    }}
                    className="text-[11px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-medium"
                  >
                    <Plus size={11} /> + New Subfolder inside this level
                  </button>
                </div>

                {isCreatingSubfolder && (
                  <div className="bg-zinc-900 border border-zinc-700 rounded-lg p-2 space-y-2">
                    <input
                      type="text"
                      autoFocus
                      placeholder="New subfolder name..."
                      value={newSubfolderName}
                      onChange={e => setNewSubfolderName(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleCreateSubfolder();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setIsCreatingSubfolder(false);
                          setNewSubfolderName('');
                        }
                      }}
                      className="w-full bg-zinc-950 border border-zinc-700 rounded px-2.5 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setIsCreatingSubfolder(false)}
                        className="px-2.5 py-1 bg-zinc-800 text-zinc-300 rounded text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateSubfolder()}
                        disabled={!newSubfolderName.trim()}
                        className="px-2.5 py-1 bg-cyan-600 disabled:opacity-50 text-white rounded text-xs font-semibold"
                      >
                        Create
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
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

      {/* Quick Formatting Bar + Edit | Preview Toggle */}
      <div className="px-3 py-1 bg-zinc-900/30 border-b border-zinc-800/70 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-0.5 overflow-x-auto">
          <button
            type="button"
            onClick={handleBold}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center transition"
            title="Bold (Ctrl+B)"
            aria-label="Bold"
          >
            <Bold size={12} />
          </button>
          <button
            type="button"
            onClick={handleItalic}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center transition"
            title="Italic (Ctrl+I)"
            aria-label="Italic"
          >
            <Italic size={12} />
          </button>
          <button
            type="button"
            onClick={handleBullet}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center transition"
            title="Bullet List (Ctrl+Shift+L)"
            aria-label="Bullet List"
          >
            <List size={12} />
          </button>
          <button
            type="button"
            onClick={handleTask}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center gap-1 transition"
            title="Task Checkbox - [ ] (Ctrl+Shift+X)"
          >
            <CheckSquare size={12} />
            <span className="text-[11px] hidden sm:inline">Task</span>
          </button>
          <button
            type="button"
            onClick={handleDivider}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center gap-1 transition"
            title="Insert Horizontal Divider --- (;l; or Ctrl+Shift+-)"
            aria-label="Insert Horizontal Divider"
          >
            <Minus size={12} />
            <span className="text-[10px] font-mono hidden sm:inline">---</span>
          </button>
          <button
            type="button"
            onClick={handleTimestamp}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-cyan-300 hover:text-cyan-200 text-xs flex items-center gap-1 transition"
            title="Insert current timestamp [HH:MM]"
          >
            <Clock size={12} />
            <span className="text-[11px]">HH:MM</span>
          </button>
        </div>

        {/* Compact Edit | Preview Pill Toggle */}
        <div className="inline-flex items-center p-0.5 bg-zinc-950 border border-zinc-800 rounded-md text-[11px] shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('edit')}
            className={`px-2 py-0.5 rounded font-medium flex items-center gap-1 transition ${
              viewMode === 'edit'
                ? 'bg-zinc-800 text-white'
                : 'text-zinc-400 hover:text-white'
            }`}
            title="Edit Markdown"
          >
            <Edit3 size={11} />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('preview')}
            className={`px-2 py-0.5 rounded font-medium flex items-center gap-1 transition ${
              viewMode === 'preview'
                ? 'bg-cyan-600 text-white'
                : 'text-zinc-400 hover:text-white'
            }`}
            title="Preview Rendered Markdown"
          >
            <Eye size={11} />
            <span>Preview</span>
          </button>
        </div>
      </div>

      {/* Compact Markdown Editor or Live Rendered Preview */}
      <div className="flex-1 min-h-0 p-2.5 flex flex-col">
        {viewMode === 'edit' ? (
          <textarea
            ref={textareaRef}
            value={bodyInput}
            onChange={handleBodyChange}
            onKeyDown={handleTextareaKeyDown}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            spellCheck
            placeholder={
              captureMode === 'append'
                ? 'Capture lecture notes, ;l; dividers, ;time; stamps, or - [ ] tasks...'
                : 'Jot down Markdown, ;l; dividers, ;meet; templates, or ;todo; tasks...'
            }
            className="w-full h-full flex-1 resize-none bg-zinc-900/40 border border-zinc-800/80 rounded-lg p-2.5 text-xs leading-relaxed text-zinc-100 placeholder-zinc-500 font-mono focus:outline-none focus:border-cyan-500 select-text"
          />
        ) : (
          <div className="w-full h-full flex-1 overflow-y-auto bg-zinc-900/40 border border-zinc-800/80 rounded-lg p-3 select-text">
            {bodyInput.trim() ? (
              <div
                className={`${
                  typeof document !== 'undefined' &&
                  document.documentElement.getAttribute('data-theme') === 'light'
                    ? 'prose'
                    : 'prose prose-invert'
                } prose-sm max-w-none text-xs leading-relaxed`}
              >
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkJoplinExtensions]}
                  urlTransform={allowQuickPreviewUrlTransform}
                  components={{
                    hr: () => <hr className="my-3 border-t-2 border-zinc-700/80 rounded-full" />,
                    a: ({ href, children, ...props }) => (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-cyan-400 underline decoration-cyan-500/50 hover:text-cyan-300"
                        {...props}
                      >
                        {children}
                      </a>
                    ),
                    input: ({ node: _node, ...props }) => {
                      if (props.type === 'checkbox') {
                        const idx = checkboxRenderIdx++;
                        return (
                          <input
                            type="checkbox"
                            checked={Boolean(props.checked)}
                            onChange={() => togglePreviewTaskCheckbox(idx)}
                            className="cursor-pointer accent-cyan-500 mr-1.5 align-middle"
                          />
                        );
                      }
                      return <input {...props} />;
                    },
                  }}
                >
                  {bodyInput}
                </ReactMarkdown>
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-[11px] text-zinc-500">
                Nothing to preview yet — switch to Edit to write Markdown.
              </div>
            )}
          </div>
        )}
      </div>

      {/* Exact target folder confirmation badge */}
      <div className="px-3 py-1 bg-zinc-950/70 border-t border-zinc-800 text-[11px] text-zinc-400 flex items-center justify-between gap-2 shrink-0">
        <span className="truncate">
          Saving to: <strong className="text-cyan-300 font-mono">{selectedFolder ? selectedFolder.split('/').pop() : 'Root / Inbox'}</strong>
          {selectedFolder && selectedFolder.includes('/') && (
            <span className="text-zinc-500 text-[10px] ml-1">({selectedFolder})</span>
          )}
        </span>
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
            <span className="text-zinc-500 flex items-center gap-1 truncate" title="Hotstrings: ;l; ;hr; ;meet; ;tbl; ;date; ;time; · Ctrl+Enter to save">
              <Sparkles size={11} className="text-cyan-400 shrink-0" />
              <span className="truncate">Hotstrings (;l;, ;meet;, ;time;) · Ctrl+Enter</span>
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
