import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView, placeholder } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import {
  Bold,
  Brackets,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Code,
  Droplet,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Folder,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Pin,
  PinOff,
  Plus,
  Quote,
  Save,
  Search,
  Sparkles,
  Strikethrough,
  Table,
  Type,
  X,
} from 'lucide-react';
import {
  AppThemePreset,
  CustomHotstring,
  HotstringMap,
  Note,
  ShortcutActionId,
  VaultProfile,
} from '../types/note';
import {
  ACTIVE_PROFILE_ID_KEY,
  getActiveProfile,
  getActiveProfileId,
  listProfiles,
  PROFILES_REGISTRY_KEY,
  reconcileActiveProfileFromStorageAndElectron,
  resolveProfileColorStyles,
  setActiveProfileId,
} from '../services/profileManager';
import {
  addNotebookToProfile,
  closeProfileDatabase,
  loadProfileQuickNoteVault,
  openProfileDatabase,
  saveNoteToProfile,
  updateNoteInProfile,
} from '../services/localVault';
import { computeNoteContentHash } from '../services/duplicateScanner';
import {
  broadcastVaultExternalUpdate,
  getElectronDesktopBridge,
} from '../services/desktopTraySettings';
import {
  DEFAULT_CUSTOM_HOTSTRINGS,
  getDefaultHotstringMap,
  readCachedCustomHotstrings,
  readCachedHotstrings,
  resolveDynamicHotstringReplacement,
} from '../services/shortcuts';
import { applyWorkspaceTheme, isLightTheme } from '../services/themes';
import { applyEditorTypography } from '../services/fonts';
import {
  applyRichMarkdownCommand,
  RichMarkdownCommand,
  toggleTableTaskByIndex,
} from '../services/markdownTools';
import {
  flushActiveTableWidgets,
  liveMarkdownExtension,
} from '../services/editor/liveMarkdownExtension';
import {
  handleSmartListEnter,
  handleSmartTabIndent,
} from '../services/editor/markdownKeymapHelpers';
import { MarkdownPreview } from './MarkdownPreview';
import { FolderBreadcrumbPicker } from './FolderBreadcrumbPicker';
import { ImageLightboxModal, LightboxImageInfo } from './ImageLightboxModal';
import { convertClipboardToMarkdown } from '../utils/htmlToMarkdown';
import {
  buildNoteImageUri,
  isSupportedImageFile,
  saveImageBlob,
} from '../services/storage/imageStore';
import {
  deriveTitleFromNoteBody,
  isDefaultUntitledTitle,
  resolveFallbackNoteTitle,
  toEditableTitleInputValue,
} from '../utils/noteTitle';
import {
  expandQuickNoteFolders,
  filterQuickNoteCandidates,
  formatFolderBreadcrumb,
  formatQuickNoteRelativeTime,
  getQuickNoteDisplayTitle,
  getQuickNoteFolderHierarchy,
  QuickNoteSearchScope,
} from '../utils/quickNoteSelection';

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
  onUpdateNote?: (id: string, updates: Partial<Note>) => Promise<void> | void;
  onExternalNoteSaved?: (note: Note, profileId: string) => void;
  onExternalNotebookCreated?: (notebookPath: string, profileId: string) => void;
}

type CaptureMode = 'new' | 'append' | 'open';
type QuickViewMode = 'edit' | 'preview';
type OpenSaveStatus = 'idle' | 'unsaved' | 'saving' | 'saved';

const QUICK_NOTE_OPACITY_STORAGE_KEY = 'notenotes_quicknote_opacity';
const QUICK_NOTE_MIN_OPACITY_PERCENT = 60;
const QUICK_NOTE_MAX_OPACITY_PERCENT = 100;

function normalizeQuickNoteOpacityPercent(rawValue: unknown): number {
  if (rawValue === null || rawValue === undefined || rawValue === '') return 100;
  const parsed = typeof rawValue === 'number' ? rawValue : Number(rawValue);
  if (!Number.isFinite(parsed)) return 100;
  const pct = parsed > 0 && parsed <= 1.0 ? parsed * 100 : parsed;
  const clamped = Math.min(
    QUICK_NOTE_MAX_OPACITY_PERCENT,
    Math.max(QUICK_NOTE_MIN_OPACITY_PERCENT, pct)
  );
  return Math.round(clamped / 5) * 5;
}

function readSavedQuickNoteOpacityPercent(): number {
  if (typeof window === 'undefined') return 100;
  try {
    const raw = window.localStorage.getItem(QUICK_NOTE_OPACITY_STORAGE_KEY);
    const normalized = normalizeQuickNoteOpacityPercent(raw);
    if (raw !== null && String(normalized) !== raw.trim()) {
      window.localStorage.setItem(QUICK_NOTE_OPACITY_STORAGE_KEY, String(normalized));
    }
    return normalized;
  } catch {
    return 100;
  }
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

const QUICK_MD_HOTSTRING_COMMANDS: [ShortcutActionId, RichMarkdownCommand][] = [
  ['md.bold', 'bold'],
  ['md.italic', 'italic'],
  ['md.strikethrough', 'strikethrough'],
  ['md.highlight', 'highlight'],
  ['md.inlineCode', 'inlineCode'],
  ['md.codeBlock', 'codeBlock'],
  ['md.h1', 'h1'],
  ['md.h2', 'h2'],
  ['md.h3', 'h3'],
  ['md.bulletList', 'bulletList'],
  ['md.orderedList', 'orderedList'],
  ['md.checkbox', 'checkbox'],
  ['md.blockquote', 'blockquote'],
  ['md.link', 'link'],
  ['md.wikilink', 'wikilink'],
  ['md.table', 'table'],
  ['md.hr', 'hr'],
  ['md.mathInline', 'mathInline'],
  ['md.mathBlock', 'mathBlock'],
  ['md.mermaid', 'mermaid'],
  ['md.callout', 'callout'],
  ['md.footnote', 'footnote'],
  ['md.subscript', 'subscript'],
  ['md.superscript', 'superscript'],
  ['md.toc', 'toc'],
  ['md.timestamp', 'timestamp'],
];

const QUICK_CMD_LOOKUP = new Map<ShortcutActionId, RichMarkdownCommand>(QUICK_MD_HOTSTRING_COMMANDS);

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
  onUpdateNote,
  onExternalNoteSaved,
  onExternalNotebookCreated,
}) => {
  const [profilesList, setProfilesList] = useState<VaultProfile[]>(() => listProfiles());
  const [targetProfileId, setTargetProfileId] = useState<string>(() => propProfileId || getActiveProfileId());
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState<boolean>(false);
  const [isFormatMenuOpen, setIsFormatMenuOpen] = useState<boolean>(false);
  const [isLoadingProfileVault, setIsLoadingProfileVault] = useState<boolean>(false);
  const [loadedNotebooks, setLoadedNotebooks] = useState<string[]>([]);
  const [loadedNotes, setLoadedNotes] = useState<Note[]>([]);
  const [loadedActiveNoteId, setLoadedActiveNoteId] = useState<string>('');
  const [standaloneHotstrings, setStandaloneHotstrings] = useState<HotstringMap>(() => readCachedHotstrings());
  const [standaloneCustomHotstrings, setStandaloneCustomHotstrings] = useState<CustomHotstring[]>(() =>
    readCachedCustomHotstrings()
  );
  const [editLightboxImage, setEditLightboxImage] = useState<LightboxImageInfo | null>(null);

  const mainActiveProfileId = propProfileId || getActiveProfileId();
  const effectiveProfileId = targetProfileId;
  const activeProfile = useMemo(() => {
    return profilesList.find(p => p.id === effectiveProfileId) || getActiveProfile();
  }, [profilesList, effectiveProfileId]);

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

  const resolvedHotstrings = useMemo<HotstringMap>(() => {
    const merged: HotstringMap = { ...getDefaultHotstringMap(), ...effectiveHotstrings };
    if (!merged['md.hr'] || !merged['md.hr'].trim()) {
      merged['md.hr'] = ';l;';
    }
    return merged;
  }, [effectiveHotstrings]);

  const resolvedCustomHotstrings = useMemo<CustomHotstring[]>(() => {
    const byTrigger = new Map<string, CustomHotstring>();
    for (const item of DEFAULT_CUSTOM_HOTSTRINGS) {
      const trigger = item.trigger.trim();
      if (trigger.length >= 2) {
        byTrigger.set(trigger, { ...item, trigger });
      }
    }
    for (const item of effectiveCustomHotstrings) {
      const trigger = (item.trigger || '').trim();
      if (trigger.length >= 2) {
        byTrigger.set(trigger, { ...item, trigger });
      }
    }
    if (!byTrigger.has(';l;') && resolvedHotstrings['md.hr'] !== ';l;') {
      byTrigger.set(';l;', {
        id: 'quicknote_fallback_hr',
        trigger: ';l;',
        replacement: '\n---\n',
        description: 'Horizontal divider',
      });
    }
    return Array.from(byTrigger.values());
  }, [effectiveCustomHotstrings, resolvedHotstrings]);

  const [appTheme, setAppTheme] = useState<AppThemePreset>(() =>
    typeof document !== 'undefined'
      ? ((document.documentElement.getAttribute('data-theme') as AppThemePreset | null) || 'dark')
      : 'dark'
  );
  const quickTheme: 'dark' | 'light' = isLightTheme(appTheme) ? 'light' : 'dark';
  const profileColorStyles = resolveProfileColorStyles(activeProfile.color, appTheme);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const syncTheme = () => {
      const next =
        (document.documentElement.getAttribute('data-theme') as AppThemePreset | null) || 'dark';
      setAppTheme(prev => (prev === next ? prev : next));
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const refreshProfiles = () => setProfilesList(listProfiles());
    window.addEventListener('notenotes:profiles-changed', refreshProfiles);
    return () => window.removeEventListener('notenotes:profiles-changed', refreshProfiles);
  }, []);

  const [captureMode, setCaptureMode] = useState<CaptureMode>('new');
  const [viewMode, setViewMode] = useState<QuickViewMode>('edit');
  const [selectedFolder, setSelectedFolder] = useState<string>(
    () => propSelectedNotebook || propActiveNote?.notebook || ''
  );
  const [openBrowseFolder, setOpenBrowseFolder] = useState<string>(
    () => propSelectedNotebook || propActiveNote?.notebook || ''
  );
  const [extraNotebooks, setExtraNotebooks] = useState<string[]>([]);
  const [isCreatingSubfolder, setIsCreatingSubfolder] = useState<boolean>(false);
  const [newSubfolderName, setNewSubfolderName] = useState<string>('');
  const [appendTargetNoteId, setAppendTargetNoteId] = useState<string>('');
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [openSearchQuery, setOpenSearchQuery] = useState<string>('');
  const [openSearchScope, setOpenSearchScope] = useState<QuickNoteSearchScope>('folder');
  const [profilePickerPath, setProfilePickerPath] = useState<string | null>(null);
  const [isOpenPickerOpen, setIsOpenPickerOpen] = useState<boolean>(false);
  const [openPickerHighlightIdx, setOpenPickerHighlightIdx] = useState<number>(0);
  const [openSaveStatus, setOpenSaveStatus] = useState<OpenSaveStatus>('idle');
  const [titleInput, setTitleInput] = useState<string>('');
  const [bodyInput, setBodyInput] = useState<string>('');
  const [cmSeedBody, setCmSeedBody] = useState<string>('');
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);
  const [opacityPercent, setOpacityPercent] = useState<number>(() =>
    readSavedQuickNoteOpacityPercent()
  );
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [errorFeedback, setErrorFeedback] = useState<string | null>(null);
  const [hasRestoredDraft, setHasRestoredDraft] = useState<boolean>(false);
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      const draftKey = `notenotes_qn_draft_${targetProfileId}`;
      const raw = window.localStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.title || parsed.content)) {
          const restoredTitle = parsed.title || '';
          const restoredBody = parsed.content || '';
          newCaptureDraftRef.current = { title: restoredTitle, body: restoredBody };
          setTitleInput(restoredTitle);
          bodyInputRef.current = restoredBody;
          setBodyInput(restoredBody);
          setCmSeedBody(restoredBody);
          if (parsed.selectedFolder !== undefined) {
            setSelectedFolder(parsed.selectedFolder);
          }
          if (parsed.captureMode === 'new' || parsed.captureMode === 'append') {
            setCaptureMode(parsed.captureMode);
          }
          setHasRestoredDraft(true);
          return;
        }
      }
    } catch {}
    setHasRestoredDraft(false);
  }, [targetProfileId]);

  useEffect(() => {
    if (captureMode === 'open') return;
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
    }
    draftSaveTimerRef.current = setTimeout(() => {
      draftSaveTimerRef.current = null;
      if (captureModeRef.current === 'open') return;
      try {
        const currentBody =
          viewMode === 'edit' && cmViewRef.current
            ? cmViewRef.current.state.doc.toString()
            : bodyInputRef.current;
        newCaptureDraftRef.current = { title: titleInput, body: currentBody };
        const draftKey = `notenotes_qn_draft_${effectiveProfileId}`;
        if (!titleInput.trim() && !currentBody.trim()) {
          window.localStorage.removeItem(draftKey);
        } else {
          const draftPayload = {
            title: titleInput,
            content: currentBody,
            selectedFolder,
            captureMode,
            updatedAt: Date.now(),
          };
          window.localStorage.setItem(draftKey, JSON.stringify(draftPayload));
        }
      } catch {}
    }, 300);
    return () => {
      if (draftSaveTimerRef.current) {
        clearTimeout(draftSaveTimerRef.current);
      }
    };
  }, [titleInput, bodyInput, selectedFolder, captureMode, effectiveProfileId, viewMode]);

  const handleDiscardDraft = useCallback(() => {
    try {
      window.localStorage.removeItem(`notenotes_qn_draft_${effectiveProfileId}`);
    } catch {}
    setTitleInput('');
    bodyInputRef.current = '';
    setBodyInput('');
    setCmSeedBody('');
    if (cmViewRef.current) {
      cmViewRef.current.dispatch({
        changes: { from: 0, to: cmViewRef.current.state.doc.length, insert: '' },
      });
    }
    setHasRestoredDraft(false);
    setStatusFeedback('Draft discarded.');
    setTimeout(() => setStatusFeedback(null), 2500);
  }, [effectiveProfileId]);

  const allNotebooks = useMemo(() => {
    const set = new Set<string>([...effectiveNotebooks, ...extraNotebooks]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [effectiveNotebooks, extraNotebooks]);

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

  const activeTopBarFolder = captureMode === 'open' ? openBrowseFolder : selectedFolder;

  const breadcrumbItems = useMemo(() => {
    const items: { label: string; path: string }[] = [{ label: 'Root / Inbox', path: '' }];
    const parts = activeTopBarFolder ? activeTopBarFolder.split('/').map(s => s.trim()).filter(Boolean) : [];
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [activeTopBarFolder]);

  const handleCreateSubfolder = useCallback(async () => {
    const cleanName = newSubfolderName.trim().replace(/\//g, '');
    if (!cleanName) return;
    const baseFolder = captureModeRef.current === 'open' ? openBrowseFolder : selectedFolder;
    const targetPath = activeBreadcrumbPath !== null ? activeBreadcrumbPath : baseFolder;
    const nextPath = targetPath ? `${targetPath}/${cleanName}` : cleanName;
    setExtraNotebooks(prev => (prev.includes(nextPath) ? prev : [...prev, nextPath]));
    if (captureModeRef.current === 'open') {
      setOpenBrowseFolder(nextPath);
    } else {
      setSelectedFolder(nextPath);
    }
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
  }, [newSubfolderName, activeBreadcrumbPath, openBrowseFolder, selectedFolder, effectiveProfileId, onExternalNotebookCreated]);

  const quickNoteRootRef = useRef<HTMLDivElement | null>(null);
  const cmViewRef = useRef<EditorView | null>(null);
  const pendingCommandRef = useRef<((view: EditorView) => void) | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const formatMenuRef = useRef<HTMLDivElement | null>(null);
  const openPickerRef = useRef<HTMLDivElement | null>(null);
  const openSearchInputRef = useRef<HTMLInputElement | null>(null);
  const openTitleInputRef = useRef<HTMLInputElement | null>(null);
  const isFormatMenuOpenRef = useRef<boolean>(isFormatMenuOpen);
  isFormatMenuOpenRef.current = isFormatMenuOpen;
  const captureModeRef = useRef<CaptureMode>(captureMode);
  captureModeRef.current = captureMode;
  const viewModeRef = useRef<QuickViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const openNoteIdRef = useRef<string | null>(openNoteId);
  openNoteIdRef.current = openNoteId;
  const effectiveProfileIdRef = useRef<string>(effectiveProfileId);
  effectiveProfileIdRef.current = effectiveProfileId;
  const effectiveNotesRef = useRef<Note[]>(effectiveNotes);
  effectiveNotesRef.current = effectiveNotes;
  const usingMainLivePropsRef = useRef<boolean>(usingMainLiveProps);
  usingMainLivePropsRef.current = usingMainLiveProps;
  const onUpdateNoteRef = useRef(onUpdateNote);
  onUpdateNoteRef.current = onUpdateNote;
  const titleInputRef = useRef<string>(titleInput);
  titleInputRef.current = titleInput;
  const selectedFolderRef = useRef<string>(selectedFolder);
  selectedFolderRef.current = selectedFolder;
  const openBodySaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openTitleSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openLastFlushedBodyRef = useRef<string>('');
  const openLastFlushedTitleRef = useRef<string>('');
  const newCaptureDraftRef = useRef<{ title: string; body: string }>({ title: '', body: '' });
  const initializedFolderRef = useRef<boolean>(false);
  const hasManualProfileSwitchRef = useRef<boolean>(false);
  const bodyInputRef = useRef<string>('');
  const bodySyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const plainPasteRequestedAtRef = useRef<number>(0);
  const loadGenRef = useRef<number>(0);
  const hotstringsRef = useRef<HotstringMap>(resolvedHotstrings);
  hotstringsRef.current = resolvedHotstrings;
  const customHotstringsRef = useRef<CustomHotstring[]>(resolvedCustomHotstrings);
  customHotstringsRef.current = resolvedCustomHotstrings;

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
          const nextTheme: AppThemePreset = data.editorPrefs?.theme || 'dark';
          applyWorkspaceTheme(nextTheme);
          setAppTheme(nextTheme);
          if (data.editorPrefs?.editorFont) {
            applyEditorTypography(data.editorPrefs.editorFont);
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
            setOpenBrowseFolder(activeFromCache.notebook);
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

  const persistOpenNoteUpdates = useCallback(
    async (targetNoteId: string, updates: Partial<Note>, pidOverride?: string) => {
      const pid = pidOverride || effectiveProfileIdRef.current;
      const noteRecord = effectiveNotesRef.current.find(n => n.id === targetNoteId);
      setOpenSaveStatus('saving');
      setErrorFeedback(null);
      try {
        if (
          usingMainLivePropsRef.current &&
          pid === effectiveProfileIdRef.current &&
          onUpdateNoteRef.current
        ) {
          await onUpdateNoteRef.current(targetNoteId, updates);
          if (typeof updates.title === 'string') {
            openLastFlushedTitleRef.current = updates.title;
          } else if (
            typeof updates.content === 'string' &&
            noteRecord &&
            isDefaultUntitledTitle(noteRecord.title, noteRecord.isTodo)
          ) {
            const derivedTitle = resolveFallbackNoteTitle(noteRecord.title, {
              isTodo: noteRecord.isTodo,
              previousTitle: noteRecord.title,
              content: updates.content,
            });
            openLastFlushedTitleRef.current = derivedTitle;
            if (openTitleInputRef.current !== document.activeElement) {
              setTitleInput(toEditableTitleInputValue(derivedTitle, noteRecord.isTodo));
            }
          }
          if (typeof updates.content === 'string') {
            openLastFlushedBodyRef.current = updates.content;
          }
        } else {
          const result = await updateNoteInProfile(pid, targetNoteId, updates);
          if (result.savedNote) {
            if (pid === effectiveProfileIdRef.current) {
              setLoadedNotes(result.allNotes);
              setLoadedNotebooks(result.customNotebooks);
              openLastFlushedBodyRef.current = result.savedNote.content;
              openLastFlushedTitleRef.current = result.savedNote.title;
              if (openTitleInputRef.current !== document.activeElement) {
                setTitleInput(
                  toEditableTitleInputValue(result.savedNote.title, result.savedNote.isTodo)
                );
              }
            }
            broadcastVaultExternalUpdate({ note: result.savedNote, profileId: pid });
          }
        }
        setOpenSaveStatus('saved');
      } catch (err) {
        setOpenSaveStatus('unsaved');
        setErrorFeedback(err instanceof Error ? err.message : 'Failed to save note edits.');
      }
    },
    []
  );

  const flushOpenNoteEdits = useCallback(
    async (options?: { noteIdOverride?: string; profileIdOverride?: string }) => {
      if (openBodySaveTimerRef.current) {
        clearTimeout(openBodySaveTimerRef.current);
        openBodySaveTimerRef.current = null;
      }
      if (openTitleSaveTimerRef.current) {
        clearTimeout(openTitleSaveTimerRef.current);
        openTitleSaveTimerRef.current = null;
      }

      const targetId = options?.noteIdOverride ?? openNoteIdRef.current;
      if (!targetId) return;

      if (viewModeRef.current === 'edit' && cmViewRef.current) {
        flushActiveTableWidgets(cmViewRef.current.dom);
      }

      const latestBody =
        viewModeRef.current === 'edit' && cmViewRef.current
          ? cmViewRef.current.state.doc.toString()
          : bodyInputRef.current;
      bodyInputRef.current = latestBody;

      const targetNote = effectiveNotesRef.current.find(n => n.id === targetId);
      const bodyChanged = latestBody !== openLastFlushedBodyRef.current;
      const resolvedTitle = resolveFallbackNoteTitle(titleInputRef.current, {
        isTodo: targetNote?.isTodo,
        previousTitle: targetNote?.title,
        content: latestBody,
      });
      const titleChanged = Boolean(targetNote) && resolvedTitle !== openLastFlushedTitleRef.current;

      if (!bodyChanged && !titleChanged) return;

      const updates: Partial<Note> = {};
      if (bodyChanged) {
        updates.content = latestBody;
        openLastFlushedBodyRef.current = latestBody;
      }
      if (titleChanged) {
        updates.title = resolvedTitle;
        openLastFlushedTitleRef.current = resolvedTitle;
      }

      await persistOpenNoteUpdates(targetId, updates, options?.profileIdOverride);
    },
    [persistOpenNoteUpdates]
  );

  const flushOpenNoteEditsRef = useRef(flushOpenNoteEdits);
  flushOpenNoteEditsRef.current = flushOpenNoteEdits;

  const handleSelectTargetProfile = useCallback(
    async (nextProfileId: string) => {
      setIsProfileMenuOpen(false);
      if (nextProfileId === targetProfileId) return;

      if (captureModeRef.current === 'open' && openNoteIdRef.current) {
        await flushOpenNoteEditsRef.current({ profileIdOverride: targetProfileId });
      }

      hasManualProfileSwitchRef.current = true;
      setActiveProfileId(nextProfileId);
      setProfilesList(listProfiles());
      setTargetProfileId(nextProfileId);
      setSelectedFolder('');
      setOpenBrowseFolder('');
      setActiveBreadcrumbPath(null);
      setIsCreatingSubfolder(false);
      setNewSubfolderName('');
      setExtraNotebooks([]);
      setAppendTargetNoteId('');
      setOpenNoteId(null);
      openNoteIdRef.current = null;
      setOpenSearchQuery('');
      setProfilePickerPath(null);
      setOpenSaveStatus('idle');
      openLastFlushedBodyRef.current = '';
      openLastFlushedTitleRef.current = '';
      if (captureModeRef.current === 'open') {
        setTitleInput('');
        bodyInputRef.current = '';
        setBodyInput('');
        setCmSeedBody('');
        setIsOpenPickerOpen(true);
      }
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
        e.preventDefault();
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

  // Close Format popover on outside click or Escape (without closing Quick Note window)
  useEffect(() => {
    if (!isFormatMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (formatMenuRef.current && !formatMenuRef.current.contains(e.target as Node)) {
        setIsFormatMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsFormatMenuOpen(false);
        cmViewRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEsc, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEsc, true);
    };
  }, [isFormatMenuOpen]);

  // Close Open Note picker on outside click
  useEffect(() => {
    if (!isOpenPickerOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (openPickerRef.current && !openPickerRef.current.contains(e.target as Node)) {
        setIsOpenPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isOpenPickerOpen]);

  // Startup profile reconciliation for standalone Quick Note window
  useEffect(() => {
    if (mode !== 'window') return;
    let cancelled = false;
    void reconcileActiveProfileFromStorageAndElectron().then(resolved => {
      if (cancelled || hasManualProfileSwitchRef.current) return;
      setProfilesList(listProfiles());
      if (resolved.id !== targetProfileId) {
        setTargetProfileId(resolved.id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [mode, targetProfileId]);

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
      setTimeout(() => {
        if (!document.activeElement?.closest('.cm-nn-table-widget')) {
          cmViewRef.current?.focus();
        }
      }, 40);
    });
    const unsubProfileChanged = api?.onActiveProfileChanged?.((nextProfileId: string) => {
      const cleanId = (nextProfileId || '').trim();
      setProfilesList(listProfiles());
      if (cleanId && cleanId !== targetProfileId) {
        hasManualProfileSwitchRef.current = false;
        setTargetProfileId(cleanId);
        setSelectedFolder('');
        setOpenBrowseFolder('');
        setActiveBreadcrumbPath(null);
      }
    });
    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === PROFILES_REGISTRY_KEY) {
        setProfilesList(listProfiles());
      }
      if (event.key === ACTIVE_PROFILE_ID_KEY && event.newValue) {
        const cleanId = event.newValue.trim();
        setProfilesList(listProfiles());
        if (cleanId && cleanId !== targetProfileId) {
          hasManualProfileSwitchRef.current = false;
          setTargetProfileId(cleanId);
          setSelectedFolder('');
          setOpenBrowseFolder('');
          setActiveBreadcrumbPath(null);
        }
      }
    };
    window.addEventListener('focus', refreshOnFocus);
    window.addEventListener('storage', handleStorageChange);
    return () => {
      unsubFocus?.();
      unsubProfileChanged?.();
      window.removeEventListener('focus', refreshOnFocus);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [mode, targetProfileId, loadTargetProfileVault]);

  useEffect(() => {
    if (viewMode === 'edit') {
      setTimeout(() => {
        if (!document.activeElement?.closest('.cm-nn-table-widget')) {
          cmViewRef.current?.focus();
        }
      }, 30);
    } else {
      cmViewRef.current = null;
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

  const activeOpenNote = useMemo(() => {
    if (!openNoteId) return null;
    return effectiveNotes.find(n => !n.trash && !n.isTrashed && n.deletedAt == null && n.id === openNoteId) || null;
  }, [openNoteId, effectiveNotes]);

  const expandedProfileFolders = useMemo(() => {
    return expandQuickNoteFolders(allNotebooks, effectiveNotes);
  }, [allNotebooks, effectiveNotes]);

  const profileHierarchy = useMemo(() => {
    return getQuickNoteFolderHierarchy(effectiveNotes, expandedProfileFolders, profilePickerPath);
  }, [effectiveNotes, expandedProfileFolders, profilePickerPath]);

  const openCandidates = useMemo(() => {
    return filterQuickNoteCandidates(effectiveNotes, {
      selectedFolder: openBrowseFolder,
      scope: openSearchScope,
      query: openSearchQuery,
      limit: 60,
    });
  }, [effectiveNotes, openBrowseFolder, openSearchScope, openSearchQuery]);

  const isHierarchicalProfileBrowse =
    openSearchScope === 'profile' && !openSearchQuery.trim();
  const navigableOpenNotes = isHierarchicalProfileBrowse
    ? profileHierarchy.directNotes
    : openCandidates;

  useEffect(() => {
    setOpenPickerHighlightIdx(prev =>
      navigableOpenNotes.length === 0 ? 0 : Math.min(prev, navigableOpenNotes.length - 1)
    );
  }, [navigableOpenNotes.length]);

  useEffect(() => {
    if (isOpenPickerOpen) {
      setTimeout(() => openSearchInputRef.current?.focus(), 20);
    }
  }, [isOpenPickerOpen]);

  // Sync external updates for the currently open note ONLY when idle and unfocused
  useEffect(() => {
    if (captureMode !== 'open' || !activeOpenNote) return;
    if (!openBodySaveTimerRef.current && activeOpenNote.content !== openLastFlushedBodyRef.current) {
      const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      const isBodyFocused =
        Boolean(activeEl?.closest('.cm-nn-table-widget')) ||
        Boolean(cmViewRef.current && (cmViewRef.current.hasFocus || (activeEl && cmViewRef.current.dom.contains(activeEl))));
      if (!isBodyFocused) {
        openLastFlushedBodyRef.current = activeOpenNote.content;
        bodyInputRef.current = activeOpenNote.content;
        setBodyInput(activeOpenNote.content);
        setCmSeedBody(activeOpenNote.content);
        if (cmViewRef.current && cmViewRef.current.state.doc.toString() !== activeOpenNote.content) {
          cmViewRef.current.dispatch({
            changes: {
              from: 0,
              to: cmViewRef.current.state.doc.length,
              insert: activeOpenNote.content,
            },
          });
        }
      }
    }
    if (!openTitleSaveTimerRef.current && activeOpenNote.title !== openLastFlushedTitleRef.current) {
      const isTitleFocused =
        typeof document !== 'undefined' &&
        openTitleInputRef.current !== null &&
        document.activeElement === openTitleInputRef.current;
      if (!isTitleFocused) {
        openLastFlushedTitleRef.current = activeOpenNote.title;
        setTitleInput(toEditableTitleInputValue(activeOpenNote.title, activeOpenNote.isTodo));
      }
    }
  }, [captureMode, activeOpenNote]);

  // Flush open note edits immediately on blur, unmount, or global flush signal
  useEffect(() => {
    const onBlurOrFlush = () => {
      if (captureModeRef.current === 'open' && openNoteIdRef.current) {
        void flushOpenNoteEditsRef.current();
      }
    };
    window.addEventListener('blur', onBlurOrFlush);
    window.addEventListener('notenotes:flush-editor', onBlurOrFlush);
    return () => {
      window.removeEventListener('blur', onBlurOrFlush);
      window.removeEventListener('notenotes:flush-editor', onBlurOrFlush);
      onBlurOrFlush();
    };
  }, []);

  const loadNoteIntoEditor = useCallback((note: Note) => {
    openLastFlushedTitleRef.current = note.title;
    openLastFlushedBodyRef.current = note.content;
    const editableTitle = toEditableTitleInputValue(note.title, note.isTodo);
    titleInputRef.current = editableTitle;
    setTitleInput(editableTitle);
    bodyInputRef.current = note.content;
    setBodyInput(note.content);
    setCmSeedBody(note.content);
    if (cmViewRef.current && cmViewRef.current.state.doc.toString() !== note.content) {
      cmViewRef.current.dispatch({
        changes: {
          from: 0,
          to: cmViewRef.current.state.doc.length,
          insert: note.content,
        },
        selection: { anchor: 0 },
      });
    }
    setOpenSaveStatus('saved');
  }, []);

  const handleSelectOpenNote = useCallback(
    async (note: Note) => {
      if (openNoteIdRef.current && openNoteIdRef.current !== note.id) {
        await flushOpenNoteEditsRef.current();
      }
      setOpenNoteId(note.id);
      openNoteIdRef.current = note.id;
      setIsOpenPickerOpen(false);
      setOpenSearchQuery('');
      setErrorFeedback(null);
      loadNoteIntoEditor(note);
      setTimeout(() => {
        if (viewModeRef.current === 'edit') {
          cmViewRef.current?.focus();
        }
      }, 20);
    },
    [loadNoteIntoEditor]
  );

  const handleMoveOpenNoteToFolder = useCallback(
    async (targetFolder: string) => {
      const currentId = openNoteIdRef.current;
      if (!currentId) return;
      const currentNote = effectiveNotesRef.current.find(n => n.id === currentId);
      if (!currentNote) return;
      const currentNb = (currentNote.notebook || '').trim();
      const nextNb = (targetFolder || '').trim();
      if (currentNb === nextNb) return;

      await persistOpenNoteUpdates(currentId, { notebook: nextNb });
      const destText = `Moved note to "${nextNb ? nextNb.split('/').pop() : 'Root / Inbox'}"`;
      setStatusFeedback(destText);
      setTimeout(() => {
        setStatusFeedback(prev => (prev === destText ? null : prev));
      }, 2500);
    },
    [persistOpenNoteUpdates]
  );

  const handleSwitchOpenBrowseDirectory = useCallback((targetFolder: string) => {
    const clean = (targetFolder || '').trim();
    setOpenBrowseFolder(clean);
    setOpenSearchScope('folder');
    setProfilePickerPath(null);
    setOpenPickerHighlightIdx(0);
    setIsOpenPickerOpen(true);
    const browseLabel = `Browsing "${clean ? clean.split('/').pop() : 'Root / Inbox'}" (note not moved)`;
    setStatusFeedback(browseLabel);
    setTimeout(() => {
      setStatusFeedback(prev => (prev === browseLabel ? null : prev));
    }, 2500);
  }, []);

  const handleSwitchCaptureMode = useCallback(
    async (nextMode: CaptureMode) => {
      const currentMode = captureModeRef.current;
      if (nextMode === currentMode) {
        if (nextMode === 'open') {
          setIsOpenPickerOpen(prev => !prev);
        }
        return;
      }

      setActiveBreadcrumbPath(null);

      if (currentMode !== 'open' && nextMode === 'open') {
        if (viewModeRef.current === 'edit' && cmViewRef.current) {
          flushActiveTableWidgets(cmViewRef.current.dom);
        }
        if (bodySyncTimerRef.current) {
          clearTimeout(bodySyncTimerRef.current);
          bodySyncTimerRef.current = null;
        }
        const latestNewBody =
          viewModeRef.current === 'edit' && cmViewRef.current
            ? cmViewRef.current.state.doc.toString()
            : bodyInputRef.current;
        newCaptureDraftRef.current = {
          title: titleInputRef.current,
          body: latestNewBody,
        };

        setCaptureMode('open');
        setOpenSearchQuery('');
        setOpenSearchScope('folder');
        setProfilePickerPath(null);
        setOpenPickerHighlightIdx(0);
        setErrorFeedback(null);

        const existingOpen = openNoteIdRef.current
          ? effectiveNotesRef.current.find(
              n => !n.trash && !n.isTrashed && n.deletedAt == null && n.id === openNoteIdRef.current
            )
          : null;
        if (existingOpen) {
          loadNoteIntoEditor(existingOpen);
          setIsOpenPickerOpen(false);
        } else {
          setOpenBrowseFolder(selectedFolderRef.current);
          setOpenNoteId(null);
          openNoteIdRef.current = null;
          setOpenSaveStatus('idle');
          openLastFlushedBodyRef.current = '';
          openLastFlushedTitleRef.current = '';
          setTitleInput('');
          bodyInputRef.current = '';
          setBodyInput('');
          setCmSeedBody('');
          if (cmViewRef.current && cmViewRef.current.state.doc.length > 0) {
            cmViewRef.current.dispatch({
              changes: { from: 0, to: cmViewRef.current.state.doc.length, insert: '' },
              selection: { anchor: 0 },
            });
          }
          setIsOpenPickerOpen(true);
        }
        return;
      }

      if (currentMode === 'open' && nextMode !== 'open') {
        await flushOpenNoteEditsRef.current();
        setIsOpenPickerOpen(false);
        setCaptureMode(nextMode);
        setErrorFeedback(null);

        const restored = newCaptureDraftRef.current;
        titleInputRef.current = restored.title;
        setTitleInput(restored.title);
        bodyInputRef.current = restored.body;
        setBodyInput(restored.body);
        setCmSeedBody(restored.body);
        if (cmViewRef.current && cmViewRef.current.state.doc.toString() !== restored.body) {
          cmViewRef.current.dispatch({
            changes: {
              from: 0,
              to: cmViewRef.current.state.doc.length,
              insert: restored.body,
            },
            selection: { anchor: restored.body.length },
          });
        }
        return;
      }

      setCaptureMode(nextMode);
    },
    [loadNoteIntoEditor]
  );

  const handleCloseWindow = useCallback(() => {
    const closeNow = () => {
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
    };

    if (captureModeRef.current === 'open' && openNoteIdRef.current) {
      void flushOpenNoteEditsRef.current().finally(closeNow);
      return;
    }
    closeNow();
  }, [mode, onClose]);

  const handleToggleAlwaysOnTop = useCallback(() => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    if (mode === 'window') {
      const api = getElectronDesktopBridge();
      void api?.setQuickNoteAlwaysOnTop?.(next);
    }
  }, [alwaysOnTop, mode]);

  const preferredOpacity = useMemo(
    () => Math.min(1, Math.max(0.6, opacityPercent / 100)),
    [opacityPercent]
  );

  const handleOpacitySliderChange = useCallback(
    (rawPercent: number) => {
      const normalized = normalizeQuickNoteOpacityPercent(rawPercent);
      setOpacityPercent(normalized);
      try {
        window.localStorage.setItem(QUICK_NOTE_OPACITY_STORAGE_KEY, String(normalized));
      } catch {
        // Ignore storage errors
      }
      if (mode === 'window') {
        const api = getElectronDesktopBridge();
        if (api?.setQuickNoteOpacity) {
          void api.setQuickNoteOpacity(normalized / 100, true);
        }
      }
    },
    [mode]
  );

  useEffect(() => {
    if (mode !== 'window') return;
    const api = getElectronDesktopBridge();
    if (!api?.setQuickNoteOpacity) return;
    const initialPreferred = readSavedQuickNoteOpacityPercent() / 100;
    void api.setQuickNoteOpacity(initialPreferred, true);
  }, [mode]);

  const runEditorCommand = useCallback(
    (fn: (view: EditorView) => void) => {
      if (viewMode !== 'edit' || !cmViewRef.current) {
        pendingCommandRef.current = fn;
        if (viewMode !== 'edit') {
          setViewMode('edit');
        }
        return;
      }
      fn(cmViewRef.current);
    },
    [viewMode]
  );

  const handleTask = useCallback(() => {
    runEditorCommand(view => applyRichMarkdownCommand(view, 'checkbox'));
  }, [runEditorCommand]);

  const handleDivider = useCallback(() => {
    runEditorCommand(view => applyRichMarkdownCommand(view, 'hr'));
  }, [runEditorCommand]);

  const handleTimestamp = useCallback(() => {
    runEditorCommand(view => {
      const stamp = formatStudyTimestamp(Date.now());
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: stamp },
        selection: { anchor: from + stamp.length },
      });
      view.focus();
    });
  }, [runEditorCommand]);

  const applyFormatCommand = useCallback(
    (cmd: RichMarkdownCommand, options?: { rows?: number; cols?: number }) => {
      setIsFormatMenuOpen(false);
      runEditorCommand(view => applyRichMarkdownCommand(view, cmd, options));
    },
    [runEditorCommand]
  );

  const handleTimestampFromMenu = useCallback(() => {
    setIsFormatMenuOpen(false);
    handleTimestamp();
  }, [handleTimestamp]);

  const formatMenuSections = useMemo(() => {
    const hs = (id: ShortcutActionId, fallback?: string): string => {
      const val = (resolvedHotstrings[id] || '').trim();
      return val || fallback || '';
    };
    return [
      {
        title: 'Text Styles',
        items: [
          {
            id: 'h1',
            label: 'H1 Heading',
            hint: 'Ctrl+1',
            icon: <Heading1 size={13} className="text-cyan-400 shrink-0" />,
            onClick: () => applyFormatCommand('h1'),
          },
          {
            id: 'h2',
            label: 'H2 Heading',
            hint: 'Ctrl+2',
            icon: <Heading2 size={13} className="text-cyan-400 shrink-0" />,
            onClick: () => applyFormatCommand('h2'),
          },
          {
            id: 'h3',
            label: 'H3 Heading',
            hint: 'Ctrl+3',
            icon: <Heading3 size={13} className="text-cyan-400 shrink-0" />,
            onClick: () => applyFormatCommand('h3'),
          },
          {
            id: 'bold',
            label: 'Bold',
            hint: 'Ctrl+B',
            icon: <Bold size={13} className="text-zinc-200 shrink-0" />,
            onClick: () => applyFormatCommand('bold'),
          },
          {
            id: 'italic',
            label: 'Italic',
            hint: 'Ctrl+I',
            icon: <Italic size={13} className="text-zinc-200 shrink-0" />,
            onClick: () => applyFormatCommand('italic'),
          },
          {
            id: 'strikethrough',
            label: 'Strikethrough',
            hint: hs('md.strikethrough', '~~'),
            icon: <Strikethrough size={13} className="text-zinc-300 shrink-0" />,
            onClick: () => applyFormatCommand('strikethrough'),
          },
          {
            id: 'highlight',
            label: 'Highlight',
            hint: hs('md.highlight', '=='),
            icon: <Highlighter size={13} className="text-amber-300 shrink-0" />,
            onClick: () => applyFormatCommand('highlight'),
          },
          {
            id: 'inlineCode',
            label: 'Inline Code',
            hint: 'Ctrl+Shift+C',
            icon: <Code size={13} className="text-emerald-300 shrink-0" />,
            onClick: () => applyFormatCommand('inlineCode'),
          },
        ],
      },
      {
        title: 'Lists & Blocks',
        items: [
          {
            id: 'bulletList',
            label: 'Bullet List',
            hint: 'Ctrl+Shift+L',
            icon: <List size={13} className="text-zinc-200 shrink-0" />,
            onClick: () => applyFormatCommand('bulletList'),
          },
          {
            id: 'orderedList',
            label: 'Numbered List',
            hint: hs('md.orderedList', '1.'),
            icon: <ListOrdered size={13} className="text-zinc-200 shrink-0" />,
            onClick: () => applyFormatCommand('orderedList'),
          },
          {
            id: 'checkbox',
            label: 'Task Checkbox',
            hint: 'Ctrl+Shift+X',
            icon: <CheckSquare size={13} className="text-cyan-300 shrink-0" />,
            onClick: () => applyFormatCommand('checkbox'),
          },
          {
            id: 'blockquote',
            label: 'Blockquote',
            hint: hs('md.blockquote', '> '),
            icon: <Quote size={13} className="text-zinc-300 shrink-0" />,
            onClick: () => applyFormatCommand('blockquote'),
          },
          {
            id: 'codeBlock',
            label: 'Code Block',
            hint: hs('md.codeBlock', '```'),
            icon: <FileCode2 size={13} className="text-emerald-300 shrink-0" />,
            onClick: () => applyFormatCommand('codeBlock'),
          },
          {
            id: 'hr',
            label: 'Divider',
            hint: hs('md.hr', ';l;'),
            icon: <Minus size={13} className="text-zinc-300 shrink-0" />,
            onClick: () => applyFormatCommand('hr'),
          },
        ],
      },
      {
        title: 'Links & Tables',
        items: [
          {
            id: 'link',
            label: 'Link',
            hint: 'Ctrl+K',
            icon: <Link2 size={13} className="text-cyan-300 shrink-0" />,
            onClick: () => applyFormatCommand('link'),
          },
          {
            id: 'wikilink',
            label: 'WikiLink',
            hint: hs('md.wikilink', '[['),
            icon: <Brackets size={13} className="text-purple-300 shrink-0" />,
            onClick: () => applyFormatCommand('wikilink'),
          },
          {
            id: 'table2x2',
            label: '2×2 Table',
            hint: '2×2',
            icon: <Table size={13} className="text-zinc-300 shrink-0" />,
            onClick: () => applyFormatCommand('table', { rows: 2, cols: 2 }),
          },
          {
            id: 'table3x3',
            label: '3×3 Table',
            hint: hs('md.table', '3×3'),
            icon: <Table size={13} className="text-cyan-300 shrink-0" />,
            onClick: () => applyFormatCommand('table', { rows: 3, cols: 3 }),
          },
          {
            id: 'timestamp',
            label: 'Video Timestamp',
            hint: hs('md.timestamp', 'HH:MM'),
            icon: <Clock size={13} className="text-cyan-300 shrink-0" />,
            onClick: handleTimestampFromMenu,
          },
        ],
      },
    ];
  }, [resolvedHotstrings, applyFormatCommand, handleTimestampFromMenu]);

  useEffect(() => {
    return () => {
      if (bodySyncTimerRef.current) {
        clearTimeout(bodySyncTimerRef.current);
      }
      if (openBodySaveTimerRef.current) {
        clearTimeout(openBodySaveTimerRef.current);
      }
      if (openTitleSaveTimerRef.current) {
        clearTimeout(openTitleSaveTimerRef.current);
      }
    };
  }, []);

  const scheduleOpenNoteBodyAutoSave = useCallback((noteId: string) => {
    if (openBodySaveTimerRef.current) {
      clearTimeout(openBodySaveTimerRef.current);
    }
    openBodySaveTimerRef.current = setTimeout(() => {
      openBodySaveTimerRef.current = null;
      if (captureModeRef.current !== 'open' || openNoteIdRef.current !== noteId) return;
      const latestDoc =
        viewModeRef.current === 'edit' && cmViewRef.current
          ? cmViewRef.current.state.doc.toString()
          : bodyInputRef.current;
      if (latestDoc === openLastFlushedBodyRef.current) {
        setOpenSaveStatus('saved');
        return;
      }
      void persistOpenNoteUpdates(noteId, { content: latestDoc });
    }, 400);
  }, [persistOpenNoteUpdates]);

  const handleCmBodyChange = useCallback(
    (nextVal: string) => {
      bodyInputRef.current = nextVal;
      if (bodySyncTimerRef.current) {
        clearTimeout(bodySyncTimerRef.current);
      }
      bodySyncTimerRef.current = setTimeout(() => {
        bodySyncTimerRef.current = null;
        setBodyInput(bodyInputRef.current);
      }, captureModeRef.current === 'open' ? 400 : 850);

      if (captureModeRef.current === 'open' && openNoteIdRef.current) {
        const targetId = openNoteIdRef.current;
        if (nextVal !== openLastFlushedBodyRef.current) {
          setOpenSaveStatus('unsaved');
        }
        scheduleOpenNoteBodyAutoSave(targetId);
      }
    },
    [scheduleOpenNoteBodyAutoSave]
  );

  const handleOpenTitleChange = useCallback(
    (newTitle: string) => {
      titleInputRef.current = newTitle;
      setTitleInput(newTitle);
      const targetId = openNoteIdRef.current;
      if (!targetId) return;
      setOpenSaveStatus('unsaved');
      if (openTitleSaveTimerRef.current) {
        clearTimeout(openTitleSaveTimerRef.current);
      }
      openTitleSaveTimerRef.current = setTimeout(() => {
        openTitleSaveTimerRef.current = null;
        if (captureModeRef.current !== 'open' || openNoteIdRef.current !== targetId) return;
        const targetNote = effectiveNotesRef.current.find(n => n.id === targetId);
        if (!targetNote) return;
        const latestBody =
          viewModeRef.current === 'edit' && cmViewRef.current
            ? cmViewRef.current.state.doc.toString()
            : bodyInputRef.current;
        const resolved = resolveFallbackNoteTitle(newTitle, {
          isTodo: targetNote.isTodo,
          previousTitle: targetNote.title,
          content: latestBody,
        });
        if (resolved !== openLastFlushedTitleRef.current) {
          void persistOpenNoteUpdates(targetId, { title: resolved });
        } else {
          setOpenSaveStatus('saved');
        }
      }, 400);
    },
    [persistOpenNoteUpdates]
  );

  const flushOpenTitle = useCallback(
    (rawTitle: string) => {
      if (openTitleSaveTimerRef.current) {
        clearTimeout(openTitleSaveTimerRef.current);
        openTitleSaveTimerRef.current = null;
      }
      const targetId = openNoteIdRef.current;
      if (!targetId) return;
      const targetNote = effectiveNotesRef.current.find(n => n.id === targetId);
      if (!targetNote) return;
      const latestBody =
        viewModeRef.current === 'edit' && cmViewRef.current
          ? cmViewRef.current.state.doc.toString()
          : bodyInputRef.current;
      const resolved = resolveFallbackNoteTitle(rawTitle, {
        isTodo: targetNote.isTodo,
        previousTitle: targetNote.title,
        content: latestBody,
      });
      if (resolved !== openLastFlushedTitleRef.current) {
        void persistOpenNoteUpdates(targetId, { title: resolved });
      } else {
        setOpenSaveStatus('saved');
      }
      const nextEditable = toEditableTitleInputValue(resolved, targetNote.isTodo);
      if (nextEditable !== titleInputRef.current) {
        titleInputRef.current = nextEditable;
        setTitleInput(nextEditable);
      }
    },
    [persistOpenNoteUpdates]
  );

  const handleSave = useCallback(
    async (action: 'close' | 'new') => {
      if (captureModeRef.current === 'open') {
        await flushOpenNoteEditsRef.current();
        handleCloseWindow();
        return;
      }
      if (viewMode === 'edit' && cmViewRef.current) {
        flushActiveTableWidgets(cmViewRef.current.dom);
      }
      if (bodySyncTimerRef.current) {
        clearTimeout(bodySyncTimerRef.current);
        bodySyncTimerRef.current = null;
      }
      const currentBody =
        viewMode === 'edit' && cmViewRef.current
          ? cmViewRef.current.state.doc.toString()
          : bodyInputRef.current;
      bodyInputRef.current = currentBody;
      const trimmedBody = currentBody.trimEnd();
      const rawTrimmedTitle = titleInput.trim();
      const trimmedTitle = isDefaultUntitledTitle(rawTrimmedTitle) ? '' : rawTrimmedTitle;
      if (!trimmedBody && !trimmedTitle) {
        setErrorFeedback('Type a quick note or title first.');
        setCmSeedBody(bodyInputRef.current);
        setViewMode('edit');
        setTimeout(() => cmViewRef.current?.focus(), 20);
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
          const nextTitle = isDefaultUntitledTitle(freshTarget.title, freshTarget.isTodo)
            ? resolveFallbackNoteTitle(freshTarget.title, {
                isTodo: freshTarget.isTodo,
                previousTitle: freshTarget.title,
                content: nextContent,
              })
            : freshTarget.title;
          savedNote = {
            ...freshTarget,
            title: nextTitle,
            content: nextContent,
            contentHash,
            updatedAt: now,
            rev: (freshTarget.rev || 1) + 1,
            trash: false,
          };
        } else {
          const hasExplicitCustomTitle =
            trimmedTitle.length > 0 && !isDefaultUntitledTitle(trimmedTitle);
          const derivedFromBody = !hasExplicitCustomTitle
            ? deriveTitleFromNoteBody(trimmedBody)
            : '';
          const finalTitle = hasExplicitCustomTitle
            ? trimmedTitle
            : derivedFromBody || `Quick Note — ${formatQuickDateTime(now)}`;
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

        try {
          window.localStorage.removeItem(`notenotes_qn_draft_${pid}`);
        } catch {}
        setHasRestoredDraft(false);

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
        bodyInputRef.current = '';
        setBodyInput('');
        setCmSeedBody('');
        if (cmViewRef.current && cmViewRef.current.state.doc.length > 0) {
          cmViewRef.current.dispatch({
            changes: { from: 0, to: cmViewRef.current.state.doc.length, insert: '' },
            selection: { anchor: 0 },
          });
        }
        setViewMode('edit');
        setTimeout(() => {
          setStatusFeedback(prev => (prev === destLabel ? null : prev));
        }, 3000);
        setTimeout(() => cmViewRef.current?.focus(), 20);
      } catch (err) {
        setErrorFeedback(err instanceof Error ? err.message : 'Failed to save quick note.');
      } finally {
        setIsSaving(false);
      }
    },
    [
      viewMode,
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

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  const handleCloseWindowRef = useRef(handleCloseWindow);
  handleCloseWindowRef.current = handleCloseWindow;

  const editorPlaceholder =
    captureMode === 'open'
      ? 'Edit note content — auto-saves smoothly as you type...'
      : captureMode === 'append'
      ? 'Capture lecture notes, ;l; dividers, ;time; stamps, or - [ ] tasks...'
      : 'Jot down Markdown, ;l; dividers, ;meet; templates, or ;todo; tasks...';

  const cmExtensions = useMemo(() => {
    return [
      markdown({ addKeymap: false }),
      liveMarkdownExtension,
      EditorView.lineWrapping,
      placeholder(editorPlaceholder),
      EditorView.contentAttributes.of({
        spellcheck: 'true',
        autocorrect: 'on',
      }),
      Prec.highest(
        EditorView.domEventHandlers({
          keydown(e, view) {
            const mod = e.ctrlKey || e.metaKey;

            if (mod && e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              void handleSaveRef.current(e.shiftKey ? 'new' : 'close');
              return true;
            }

            const targetEl = e.target as HTMLElement | null;
            if (targetEl?.closest('.cm-nn-table-widget')) {
              return false;
            }

            if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') {
              plainPasteRequestedAtRef.current = Date.now();
              return false;
            }

            if (mod && !e.shiftKey && !e.altKey) {
              const lower = e.key.toLowerCase();
              if (lower === 'b') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, 'bold');
                return true;
              }
              if (lower === 'i') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, 'italic');
                return true;
              }
              if (lower === 'k') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, 'link');
                return true;
              }
              if (e.key === '1' || e.key === '2' || e.key === '3') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, e.key === '1' ? 'h1' : e.key === '2' ? 'h2' : 'h3');
                return true;
              }
            }

            if (mod && e.shiftKey && !e.altKey) {
              const lower = e.key.toLowerCase();
              if (lower === 'l') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, 'bulletList');
                return true;
              }
              if (lower === 'x') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, 'checkbox');
                return true;
              }
              if (lower === 'c') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, 'inlineCode');
                return true;
              }
              if (e.key === '-' || e.key === '_') {
                e.preventDefault();
                e.stopPropagation();
                applyRichMarkdownCommand(view, 'hr');
                return true;
              }
            }

            if (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey && !e.isComposing && !view.composing) {
              if (handleSmartListEnter(view)) {
                e.preventDefault();
                e.stopPropagation();
                return true;
              }
            }

            if (e.key === 'Tab' && !mod && !e.altKey) {
              if (handleSmartTabIndent(view, e.shiftKey)) {
                e.preventDefault();
                e.stopPropagation();
                return true;
              }
            }

            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              if (isFormatMenuOpenRef.current) {
                setIsFormatMenuOpen(false);
                return true;
              }
              handleCloseWindowRef.current();
              return true;
            }

            return false;
          },
          paste(e, view) {
            const targetEl = e.target as HTMLElement | null;
            if (targetEl?.closest('.cm-nn-table-widget')) return false;

            const clipboard = e.clipboardData;
            if (!clipboard) return false;

            const forcePlainText = Date.now() - plainPasteRequestedAtRef.current < 500;
            plainPasteRequestedAtRef.current = 0;

            const html = clipboard.getData('text/html') || '';
            const plain = clipboard.getData('text/plain') || '';

            const pastedImages: File[] = [];
            if (!forcePlainText) {
              if (clipboard.items && clipboard.items.length > 0) {
                for (const item of Array.from(clipboard.items)) {
                  if (item.kind === 'file' && item.type.startsWith('image/')) {
                    const file = item.getAsFile();
                    if (file) pastedImages.push(file);
                  }
                }
              }
              if (pastedImages.length === 0 && clipboard.files && clipboard.files.length > 0) {
                for (const file of Array.from(clipboard.files)) {
                  if (isSupportedImageFile(file.name, file.type)) {
                    pastedImages.push(file);
                  }
                }
              }
            }

            const hasHtmlTable = /<table\b/i.test(html);
            if (pastedImages.length > 0 && !hasHtmlTable) {
              e.preventDefault();
              e.stopPropagation();
              void (async () => {
                const snippets: string[] = [];
                for (const file of pastedImages) {
                  const imageId = await saveImageBlob(file, {
                    fileName: file.name || 'image.png',
                    mimeType: file.type,
                  });
                  const baseAlt = file.name ? file.name.replace(/\.[^.]+$/, '').trim() : '';
                  const alt = baseAlt && baseAlt.toLowerCase() !== 'image' ? baseAlt : 'image';
                  snippets.push(`![${alt}](${buildNoteImageUri(imageId)})`);
                }
                if (snippets.length === 0) return;
                const insertText = snippets.join('\n');
                const { from, to } = view.state.selection.main;
                view.dispatch({
                  changes: { from, to, insert: insertText },
                  selection: { anchor: from + insertText.length },
                  userEvent: 'input.paste',
                  scrollIntoView: true,
                });
              })();
              return true;
            }

            const converted = convertClipboardToMarkdown({ html, plain, forcePlainText });
            if (!converted.handled) return false;

            e.preventDefault();
            e.stopPropagation();
            const { from, to } = view.state.selection.main;
            view.dispatch({
              changes: { from, to, insert: converted.text },
              selection: { anchor: from + converted.text.length },
              userEvent: 'input.paste',
              scrollIntoView: true,
            });
            return true;
          },
        })
      ),
      EditorView.updateListener.of(update => {
        if (
          !update.docChanged ||
          update.view.composing ||
          (typeof document !== 'undefined' &&
            Boolean((document.activeElement as HTMLElement | null)?.closest('.cm-nn-table-widget')))
        ) {
          return;
        }
        const isTyping = update.transactions.some(
          tr => tr.isUserEvent('input') && !tr.isUserEvent('input.paste') && !tr.isUserEvent('input.drop')
        );
        if (!isTyping) return;

        const sel = update.state.selection.main;
        if (!sel.empty) return;

        const head = sel.head;
        const line = update.state.doc.lineAt(head);
        const before = line.text.slice(0, head - line.from);
        if (before.length < 2) return;

        // 1. Custom text-expansion hotstrings (sorted longest-first)
        const customMatches = customHotstringsRef.current
          .filter(item => item.trigger.length >= 2 && before.endsWith(item.trigger))
          .sort((a, b) => b.trigger.length - a.trigger.length);

        // 2. Built-in command hotstrings (;l;, ;b;, ;i;, ;todo;, ;ul;, etc.)
        const actionMatches = (Object.entries(hotstringsRef.current) as [ShortcutActionId, string][])
          .map(([id, raw]) => ({ id, trigger: (raw || '').trim() }))
          .filter(
            item =>
              item.trigger.length >= 2 &&
              QUICK_CMD_LOOKUP.has(item.id) &&
              before.endsWith(item.trigger)
          )
          .sort((a, b) => b.trigger.length - a.trigger.length);

        const bestCustom = customMatches[0];
        const bestAction = actionMatches[0];

        if (bestCustom && (!bestAction || bestCustom.trigger.length >= bestAction.trigger.length)) {
          const { trigger, replacement } = bestCustom;
          const resolvedReplacement = resolveDynamicHotstringReplacement(replacement);
          queueMicrotask(() => {
            const view = cmViewRef.current;
            if (!view) return;
            const curHead = view.state.selection.main.head;
            if (curHead < trigger.length) return;
            if (view.state.sliceDoc(curHead - trigger.length, curHead) !== trigger) return;

            view.dispatch({
              changes: { from: curHead - trigger.length, to: curHead, insert: resolvedReplacement },
              selection: { anchor: curHead - trigger.length + resolvedReplacement.length },
            });
            view.focus();
          });
          return;
        }

        if (bestAction) {
          const { id, trigger } = bestAction;
          const mdCmd = QUICK_CMD_LOOKUP.get(id);
          if (!mdCmd) return;
          queueMicrotask(() => {
            const view = cmViewRef.current;
            if (!view) return;
            const curHead = view.state.selection.main.head;
            if (curHead < trigger.length) return;
            if (view.state.sliceDoc(curHead - trigger.length, curHead) !== trigger) return;

            view.dispatch({
              changes: { from: curHead - trigger.length, to: curHead, insert: '' },
              selection: { anchor: curHead - trigger.length },
            });
            applyRichMarkdownCommand(view, mdCmd, mdCmd === 'table' ? { rows: 3, cols: 3 } : undefined);
          });
        }
      }),
    ];
  }, [editorPlaceholder]);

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
            bodyInputRef.current = nextVal;
            setBodyInput(nextVal);
            setCmSeedBody(nextVal);
            if (cmViewRef.current && cmViewRef.current.state.doc.toString() !== nextVal) {
              cmViewRef.current.dispatch({
                changes: { from: 0, to: cmViewRef.current.state.doc.length, insert: nextVal },
              });
            }
            if (captureModeRef.current === 'open' && openNoteIdRef.current) {
              void persistOpenNoteUpdates(openNoteIdRef.current, { content: nextVal });
            }
            break;
          }
          seen++;
        }
      }
    },
    [bodyInput, persistOpenNoteUpdates]
  );

  const togglePreviewTableTaskCheckbox = useCallback(
    (targetTableIdx: number) => {
      const nextVal = toggleTableTaskByIndex(bodyInput, targetTableIdx);
      if (nextVal === bodyInput) return;
      bodyInputRef.current = nextVal;
      setBodyInput(nextVal);
      setCmSeedBody(nextVal);
      if (cmViewRef.current && cmViewRef.current.state.doc.toString() !== nextVal) {
        cmViewRef.current.dispatch({
          changes: { from: 0, to: cmViewRef.current.state.doc.length, insert: nextVal },
        });
      }
      if (captureModeRef.current === 'open' && openNoteIdRef.current) {
        void persistOpenNoteUpdates(openNoteIdRef.current, { content: nextVal });
      }
    },
    [bodyInput, persistOpenNoteUpdates]
  );

  const quickCmBasicSetup = useMemo(
    () => ({
      lineNumbers: false,
      foldGutter: false,
      highlightActiveLineGutter: false,
      autocompletion: false,
    }),
    []
  );

  const handleSwitchToEdit = useCallback(() => {
    setCmSeedBody(bodyInputRef.current);
    setViewMode('edit');
  }, []);

  const handleSwitchToPreview = useCallback(() => {
    if (cmViewRef.current) {
      flushActiveTableWidgets(cmViewRef.current.dom);
      const latest = cmViewRef.current.state.doc.toString();
      bodyInputRef.current = latest;
      setBodyInput(latest);
    } else {
      setBodyInput(bodyInputRef.current);
    }
    if (bodySyncTimerRef.current) {
      clearTimeout(bodySyncTimerRef.current);
      bodySyncTimerRef.current = null;
    }
    setViewMode('preview');
  }, []);

  const hasElectronOpacityBridge =
    mode === 'window' && Boolean(getElectronDesktopBridge()?.setQuickNoteOpacity);

  const containerClass =
    mode === 'window'
      ? 'h-screen w-screen bg-zinc-950 text-zinc-100 flex flex-col overflow-hidden select-none'
      : 'fixed bottom-5 right-5 z-[85] w-[440px] max-w-[calc(100vw-24px)] h-[380px] max-h-[calc(100vh-40px)] bg-zinc-950 border border-zinc-700/90 rounded-xl shadow-2xl text-zinc-100 flex flex-col overflow-hidden transition-opacity duration-200 ease-out';

  return (
    <div
      ref={quickNoteRootRef}
      role={mode === 'overlay' ? 'dialog' : undefined}
      aria-label="Quick Note Mini Window"
      className={containerClass}
      style={!hasElectronOpacityBridge ? { opacity: preferredOpacity } : undefined}
    >
      {/* Top Header */}
      <div className="min-h-10 py-1 px-2.5 bg-zinc-900 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-5 h-5 rounded bg-cyan-600 flex items-center justify-center text-white font-mono text-[11px] font-bold shrink-0">
            N
          </div>
          <span className="font-semibold text-xs text-white truncate">Quick Note</span>
          <div ref={profileMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setIsFormatMenuOpen(false);
                setProfilesList(listProfiles());
                setIsProfileMenuOpen(prev => !prev);
              }}
              aria-haspopup="listbox"
              aria-expanded={isProfileMenuOpen}
              style={profileColorStyles.badgeStyle}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-medium transition hover:brightness-110 shrink-0"
              title={`Destination vault: ${activeProfile.name} (${activeProfile.slug}) — Click to switch`}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={profileColorStyles.dotStyle}
              />
              <span className="max-w-[100px] truncate font-medium">{activeProfile.name}</span>
              <ChevronDown
                size={11}
                className={`opacity-75 transition-transform ${isProfileMenuOpen ? 'rotate-180' : ''}`}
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
                    const pColorStyles = resolveProfileColorStyles(p.color, appTheme);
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
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={pColorStyles.dotStyle}
                          />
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

        <div className="flex items-center gap-1 shrink-0 ml-auto">
          <div
            role="tablist"
            aria-label="Quick Note Mode"
            className="inline-flex items-center p-0.5 bg-zinc-950 border border-zinc-800 rounded-md text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={captureMode === 'new'}
              onClick={() => void handleSwitchCaptureMode('new')}
              className={`px-1.5 py-0.5 rounded font-medium transition whitespace-nowrap ${
                captureMode === 'new'
                  ? 'bg-cyan-600 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              New Note
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={captureMode === 'append'}
              onClick={() => void handleSwitchCaptureMode('append')}
              className={`px-1.5 py-0.5 rounded font-medium transition whitespace-nowrap ${
                captureMode === 'append'
                  ? 'bg-cyan-600 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Append
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={captureMode === 'open'}
              onClick={() => void handleSwitchCaptureMode('open')}
              className={`px-1.5 py-0.5 rounded font-medium transition whitespace-nowrap ${
                captureMode === 'open'
                  ? 'bg-cyan-600 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Open Note
            </button>
          </div>

          <div
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-zinc-950/90 border border-zinc-800 text-[10px] text-zinc-300"
            title={`Window Opacity: ${opacityPercent}%`}
          >
            <Droplet
              size={11}
              className={
                opacityPercent < 100
                  ? 'text-cyan-400 shrink-0'
                  : 'text-zinc-400 shrink-0'
              }
            />
            <input
              type="range"
              min={QUICK_NOTE_MIN_OPACITY_PERCENT}
              max={QUICK_NOTE_MAX_OPACITY_PERCENT}
              step={5}
              value={opacityPercent}
              onChange={e => handleOpacitySliderChange(Number(e.target.value))}
              aria-label="Quick Note Window Opacity"
              className="w-11 h-1 bg-zinc-700 rounded-full appearance-none cursor-pointer accent-cyan-400"
            />
            <span className="font-mono tabular-nums text-[10px] text-zinc-300 w-[29px] text-right shrink-0">
              {opacityPercent}%
            </span>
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

      {hasRestoredDraft && captureMode !== 'open' && (
        <div className="px-3 py-1 bg-amber-500/15 border-b border-amber-500/30 text-[11px] text-amber-200 flex items-center justify-between gap-2 shrink-0">
          <span className="flex items-center gap-1.5 truncate">
            <Clock size={12} className="text-amber-400 shrink-0" />
            <span className="truncate">Draft restored from previous session.</span>
          </span>
          <button
            type="button"
            onClick={handleDiscardDraft}
            className="px-2 py-0.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 rounded text-[10px] font-medium transition shrink-0"
          >
            Discard Draft
          </button>
        </div>
      )}

      {/* Destination Notebook & Title / Append Target / Open Note Picker */}
      <div className="px-3 py-2 bg-zinc-900/50 border-b border-zinc-800/80 space-y-2 shrink-0">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-300 font-medium overflow-x-auto min-w-0">
              <Folder size={13} className="text-cyan-400 shrink-0" />
              <span className="text-zinc-400 shrink-0">
                {captureMode === 'open' ? 'Browse:' : 'Save to Folder:'}
              </span>
              <span className="text-cyan-300 font-mono truncate">
                {activeTopBarFolder ? activeTopBarFolder.replace(/\//g, ' › ') : 'Inbox (Root)'}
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
                Create Subfolder inside <code className="text-cyan-300">{activeTopBarFolder || 'Root'}</code> ({activeProfile.name}):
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
                        activeTopBarFolder === item.path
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
                      if (captureMode === 'open') {
                        setOpenBrowseFolder(activeBreadcrumbPath);
                        setOpenSearchScope('folder');
                        setOpenPickerHighlightIdx(0);
                        setIsOpenPickerOpen(true);
                        setActiveBreadcrumbPath(null);
                      } else {
                        setSelectedFolder(activeBreadcrumbPath);
                        setActiveBreadcrumbPath(null);
                      }
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition flex items-center gap-1.5 ${
                      activeTopBarFolder === activeBreadcrumbPath
                        ? 'bg-cyan-600 text-white font-semibold'
                        : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200'
                    }`}
                  >
                    <Folder size={13} className="text-cyan-400 shrink-0" />
                    <span className="truncate">
                      {captureMode === 'open'
                        ? `Browse notes in \u201C${activeBreadcrumbPath.split('/').pop() || 'Root'}\u201D`
                        : `Save directly in \u201C${activeBreadcrumbPath.split('/').pop() || 'Root'}\u201D`}
                    </span>
                  </button>

                  {getDirectChildren(activeBreadcrumbPath).map(childPath => {
                    const folderName = childPath.split('/').pop() || childPath;
                    const isSelected = activeTopBarFolder === childPath || activeTopBarFolder.startsWith(`${childPath}/`);
                    return (
                      <button
                        key={childPath}
                        type="button"
                        onClick={() => {
                          if (captureMode === 'open') {
                            setOpenBrowseFolder(childPath);
                            setOpenSearchScope('folder');
                            setOpenPickerHighlightIdx(0);
                            setActiveBreadcrumbPath(childPath);
                          } else {
                            setSelectedFolder(childPath);
                            setActiveBreadcrumbPath(childPath);
                          }
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition flex items-center justify-between gap-2 ${
                          activeTopBarFolder === childPath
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
                      {captureMode === 'open'
                        ? 'No subfolders here. Click above to browse notes here.'
                        : 'No subfolders here. Click above to save directly.'}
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
            onFocus={() => {
              if (titleInput && isDefaultUntitledTitle(titleInput)) {
                setTitleInput('');
              }
            }}
            onChange={e => {
              setTitleInput(e.target.value);
            }}
            onBlur={() => {
              if (titleInput && isDefaultUntitledTitle(titleInput)) {
                setTitleInput('');
              }
            }}
            onKeyDown={e => {
              if (
                titleInput.length > 0 &&
                isDefaultUntitledTitle(titleInput) &&
                e.key.length === 1 &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey
              ) {
                setTitleInput('');
              }
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSave(e.shiftKey ? 'new' : 'close');
              } else if (e.key === 'Escape') {
                e.preventDefault();
                if (isFormatMenuOpen) {
                  setIsFormatMenuOpen(false);
                  return;
                }
                handleCloseWindow();
              }
            }}
            placeholder="Untitled Note (auto from first line if left blank)"
            aria-label="Quick note title"
            className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
          />
        ) : captureMode === 'open' ? (
          <div ref={openPickerRef} className="space-y-1.5 relative">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIsOpenPickerOpen(prev => !prev)}
                aria-expanded={isOpenPickerOpen}
                aria-label="Choose note to open"
                className="flex-1 min-w-0 bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 hover:border-cyan-500/50 rounded-lg px-2.5 py-1 text-xs flex items-center justify-between gap-2 transition"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <FileText size={12} className="text-cyan-400 shrink-0" />
                  <span className="truncate text-zinc-200 font-medium">
                    {activeOpenNote
                      ? getQuickNoteDisplayTitle(activeOpenNote)
                      : 'Select an existing note to view & edit…'}
                  </span>
                  {activeOpenNote && (
                    <span className="text-[10px] font-mono text-zinc-500 truncate hidden sm:inline">
                      ({activeOpenNote.notebook || 'Root'})
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1.5 shrink-0">
                  {activeOpenNote && openSaveStatus !== 'idle' && (
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        openSaveStatus === 'saving'
                          ? 'bg-cyan-500/15 text-cyan-300'
                          : openSaveStatus === 'unsaved'
                          ? 'bg-amber-500/15 text-amber-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {openSaveStatus === 'saving'
                        ? 'Saving…'
                        : openSaveStatus === 'unsaved'
                        ? 'Unsaved'
                        : 'Saved'}
                    </span>
                  )}
                  <ChevronDown
                    size={12}
                    className={`text-zinc-400 transition-transform ${isOpenPickerOpen ? 'rotate-180 text-cyan-300' : ''}`}
                  />
                </span>
              </button>
            </div>

            {isOpenPickerOpen && (
              <div
                role="listbox"
                aria-label="Notes in folder or profile"
                className="absolute left-0 right-0 top-full mt-1 bg-zinc-950 border border-cyan-500/40 rounded-lg p-2 space-y-1.5 shadow-2xl z-40"
              >
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1 min-w-0">
                    <Search
                      size={12}
                      className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
                    />
                    <input
                      ref={openSearchInputRef}
                      type="text"
                      value={openSearchQuery}
                      onChange={e => {
                        setOpenSearchQuery(e.target.value);
                        setOpenPickerHighlightIdx(0);
                      }}
                      onKeyDown={e => {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setOpenPickerHighlightIdx(prev =>
                            navigableOpenNotes.length === 0 ? 0 : (prev + 1) % navigableOpenNotes.length
                          );
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setOpenPickerHighlightIdx(prev =>
                            navigableOpenNotes.length === 0
                              ? 0
                              : (prev - 1 + navigableOpenNotes.length) % navigableOpenNotes.length
                          );
                        } else if (e.key === 'Enter') {
                          e.preventDefault();
                          const pick = navigableOpenNotes[openPickerHighlightIdx] || navigableOpenNotes[0];
                          if (pick) {
                            void handleSelectOpenNote(pick);
                          }
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsOpenPickerOpen(false);
                        }
                      }}
                      placeholder={
                        openSearchScope === 'folder'
                          ? `Search in ${openBrowseFolder ? openBrowseFolder.split('/').pop() : 'Inbox (Root)'}…`
                          : `Search all notes in ${activeProfile.name}…`
                      }
                      aria-label="Search existing notes"
                      className="w-full bg-zinc-900 border border-zinc-700/80 rounded-md pl-7 pr-6 py-1 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
                    />
                    {openSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setOpenSearchQuery('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white"
                        aria-label="Clear search"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>

                  <div className="inline-flex items-center p-0.5 bg-zinc-900 border border-zinc-800 rounded-md text-[10px] shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenSearchScope('folder');
                        setOpenPickerHighlightIdx(0);
                      }}
                      className={`px-1.5 py-0.5 rounded font-medium transition ${
                        openSearchScope === 'folder'
                          ? 'bg-cyan-600 text-white'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                      title="Show notes in current folder"
                    >
                      Folder
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenSearchScope('profile');
                        setProfilePickerPath(null);
                        setOpenPickerHighlightIdx(0);
                      }}
                      className={`px-1.5 py-0.5 rounded font-medium transition ${
                        openSearchScope === 'profile'
                          ? 'bg-cyan-600 text-white'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                      title={`Browse folders & notes across ${activeProfile.name}`}
                    >
                      All Profile
                    </button>
                  </div>
                </div>

                {isHierarchicalProfileBrowse ? (
                  <div className="space-y-1.5">
                    {/* Hierarchical Breadcrumb Path inside All Profile */}
                    <div className="flex items-center gap-1 text-[10px] text-zinc-400 overflow-x-auto px-1 py-0.5 border-b border-zinc-800/80">
                      <button
                        type="button"
                        onClick={() => {
                          setProfilePickerPath(null);
                          setOpenPickerHighlightIdx(0);
                        }}
                        className={`px-1.5 py-0.5 rounded transition shrink-0 ${
                          profilePickerPath === null
                            ? 'bg-cyan-500/20 text-cyan-300 font-semibold'
                            : 'hover:bg-zinc-800 hover:text-white'
                        }`}
                      >
                        All Folders
                      </button>
                      {profilePickerPath !== null && (
                        <>
                          <ChevronRight size={10} className="text-zinc-600 shrink-0" />
                          <button
                            type="button"
                            onClick={() => {
                              setProfilePickerPath('');
                              setOpenPickerHighlightIdx(0);
                            }}
                            className={`px-1.5 py-0.5 rounded transition shrink-0 ${
                              profilePickerPath === ''
                                ? 'bg-cyan-500/20 text-cyan-300 font-semibold'
                                : 'hover:bg-zinc-800 hover:text-white'
                            }`}
                          >
                            Root
                          </button>
                        </>
                      )}
                      {profilePickerPath &&
                        profilePickerPath
                          .split('/')
                          .filter(Boolean)
                          .map((seg, segIdx, segArr) => {
                            const segPath = segArr.slice(0, segIdx + 1).join('/');
                            const isLastSeg = segIdx === segArr.length - 1;
                            return (
                              <React.Fragment key={segPath}>
                                <ChevronRight size={10} className="text-zinc-600 shrink-0" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setProfilePickerPath(segPath);
                                    setOpenPickerHighlightIdx(0);
                                  }}
                                  className={`px-1.5 py-0.5 rounded transition truncate max-w-[110px] shrink-0 ${
                                    isLastSeg
                                      ? 'bg-cyan-500/20 text-cyan-300 font-semibold'
                                      : 'hover:bg-zinc-800 hover:text-white'
                                  }`}
                                  title={segPath}
                                >
                                  {seg}
                                </button>
                              </React.Fragment>
                            );
                          })}
                    </div>

                    <div className="max-h-44 overflow-y-auto space-y-0.5 pr-0.5">
                      {/* Top-level Root / Inbox entry when browsing top-level folders */}
                      {profilePickerPath === null &&
                        (profileHierarchy.rootNoteCount > 0 || profileHierarchy.subfolders.length === 0) && (
                          <button
                            type="button"
                            onClick={() => {
                              setProfilePickerPath('');
                              setOpenPickerHighlightIdx(0);
                            }}
                            className="w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center justify-between gap-2 text-zinc-200 hover:bg-zinc-900 transition"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <Folder size={12} className="text-cyan-400 shrink-0" />
                              <span className="truncate font-medium">Root / Inbox</span>
                            </span>
                            <span className="flex items-center gap-1.5 text-[10px] text-zinc-500 shrink-0">
                              <span className="tabular-nums">
                                {profileHierarchy.rootNoteCount}{' '}
                                {profileHierarchy.rootNoteCount === 1 ? 'note' : 'notes'}
                              </span>
                              <ChevronRight size={12} />
                            </span>
                          </button>
                        )}

                      {/* Direct Parent / Subfolder Entries */}
                      {profileHierarchy.subfolders.map(folderEntry => (
                        <button
                          key={folderEntry.path}
                          type="button"
                          onClick={() => {
                            setProfilePickerPath(folderEntry.path);
                            setOpenPickerHighlightIdx(0);
                          }}
                          className="w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center justify-between gap-2 text-zinc-200 hover:bg-zinc-900 transition"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <Folder size={12} className="text-cyan-400 shrink-0" />
                            <span className="truncate font-medium">{folderEntry.name}</span>
                          </span>
                          <span className="flex items-center gap-1.5 text-[10px] text-zinc-500 shrink-0">
                            {folderEntry.subfolderCount > 0 && (
                              <span className="px-1 py-0.2 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 tabular-nums">
                                {folderEntry.subfolderCount}{' '}
                                {folderEntry.subfolderCount === 1 ? 'folder' : 'folders'}
                              </span>
                            )}
                            <span className="tabular-nums">
                              {folderEntry.recursiveNoteCount}{' '}
                              {folderEntry.recursiveNoteCount === 1 ? 'note' : 'notes'}
                            </span>
                            <ChevronRight size={12} />
                          </span>
                        </button>
                      ))}

                      {/* Notes inside the drilled folder (never rendered as a flat list at top-level) */}
                      {profilePickerPath !== null &&
                        profileHierarchy.directNotes.map((candidate, idx) => {
                          const isCurrent = candidate.id === openNoteId;
                          const isHighlighted = idx === openPickerHighlightIdx;
                          const displayTitle = getQuickNoteDisplayTitle(candidate);
                          return (
                            <button
                              key={candidate.id}
                              type="button"
                              role="option"
                              aria-selected={isCurrent}
                              onMouseEnter={() => setOpenPickerHighlightIdx(idx)}
                              onClick={() => void handleSelectOpenNote(candidate)}
                              className={`w-full text-left px-2 py-1.5 rounded-md text-xs flex items-center justify-between gap-2 transition ${
                                isCurrent
                                  ? 'bg-cyan-600/25 border border-cyan-500/40 text-cyan-100'
                                  : isHighlighted
                                  ? 'bg-zinc-800 text-white'
                                  : 'text-zinc-300 hover:bg-zinc-900'
                              }`}
                            >
                              <span className="flex items-center gap-1.5 min-w-0">
                                <FileText
                                  size={12}
                                  className={isCurrent ? 'text-cyan-300 shrink-0' : 'text-zinc-500 shrink-0'}
                                />
                                <span className="truncate font-medium">{displayTitle}</span>
                              </span>
                              <span className="text-[10px] text-zinc-500 shrink-0 tabular-nums">
                                {formatQuickNoteRelativeTime(candidate.updatedAt)}
                              </span>
                            </button>
                          );
                        })}

                      {profilePickerPath !== null &&
                        profileHierarchy.subfolders.length === 0 &&
                        profileHierarchy.directNotes.length === 0 && (
                          <div className="px-2 py-3 text-center text-[11px] text-zinc-500">
                            No notes inside &ldquo;{profilePickerPath ? profilePickerPath.split('/').pop() : 'Root / Inbox'}&rdquo;.
                          </div>
                        )}
                    </div>
                  </div>
                ) : (
                  <div className="max-h-44 overflow-y-auto space-y-0.5 pr-0.5">
                    {openCandidates.length > 0 ? (
                      openCandidates.map((candidate, idx) => {
                        const isCurrent = candidate.id === openNoteId;
                        const isHighlighted = idx === openPickerHighlightIdx;
                        const displayTitle = getQuickNoteDisplayTitle(candidate);
                        const showBreadcrumbHeader = openSearchScope === 'profile' && Boolean(openSearchQuery.trim());
                        return (
                          <button
                            key={candidate.id}
                            type="button"
                            role="option"
                            aria-selected={isCurrent}
                            onMouseEnter={() => setOpenPickerHighlightIdx(idx)}
                            onClick={() => void handleSelectOpenNote(candidate)}
                            className={`w-full text-left px-2 py-1.5 rounded-md text-xs transition ${
                              isCurrent
                                ? 'bg-cyan-600/25 border border-cyan-500/40 text-cyan-100'
                                : isHighlighted
                                ? 'bg-zinc-800 text-white'
                                : 'text-zinc-300 hover:bg-zinc-900'
                            }`}
                          >
                            {showBreadcrumbHeader && (
                              <div className="flex items-center gap-1 text-[10px] font-mono text-cyan-300/80 truncate mb-0.5">
                                <Folder size={10} className="shrink-0 text-cyan-400/80" />
                                <span className="truncate">{formatFolderBreadcrumb(candidate.notebook)}</span>
                              </div>
                            )}
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 min-w-0">
                                <FileText
                                  size={12}
                                  className={isCurrent ? 'text-cyan-300 shrink-0' : 'text-zinc-500 shrink-0'}
                                />
                                <span className="truncate font-medium">{displayTitle}</span>
                                {!showBreadcrumbHeader &&
                                  candidate.notebook &&
                                  candidate.notebook !== openBrowseFolder && (
                                    <span className="text-[10px] font-mono text-zinc-500 truncate shrink-0 max-w-[110px]">
                                      {candidate.notebook}
                                    </span>
                                  )}
                              </span>
                              <span className="text-[10px] text-zinc-500 shrink-0 tabular-nums">
                                {formatQuickNoteRelativeTime(candidate.updatedAt)}
                              </span>
                            </div>
                          </button>
                        );
                      })
                    ) : (
                      <div className="px-2 py-3 text-center space-y-1.5">
                        <div className="text-[11px] text-zinc-500">
                          {openSearchQuery
                            ? `No matching notes found in ${
                                openSearchScope === 'folder' ? 'this folder' : activeProfile.name
                              }.`
                            : `No notes in "${openBrowseFolder || 'Inbox (Root)'}".`}
                        </div>
                        {openSearchScope === 'folder' && (
                          <button
                            type="button"
                            onClick={() => {
                              setOpenSearchScope('profile');
                              setProfilePickerPath(null);
                              setOpenPickerHighlightIdx(0);
                            }}
                            className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-cyan-300 text-[11px] font-medium transition"
                          >
                            Browse all folders in {activeProfile.name}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {activeOpenNote && !isOpenPickerOpen && (
              <input
                ref={openTitleInputRef}
                type="text"
                value={titleInput}
                onFocus={() => {
                  if (titleInput && isDefaultUntitledTitle(titleInput, activeOpenNote.isTodo)) {
                    titleInputRef.current = '';
                    setTitleInput('');
                  }
                }}
                onChange={e => handleOpenTitleChange(e.target.value)}
                onBlur={e => flushOpenTitle(e.target.value)}
                onKeyDown={e => {
                  if (
                    titleInput.length > 0 &&
                    isDefaultUntitledTitle(titleInput, activeOpenNote.isTodo) &&
                    e.key.length === 1 &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.altKey
                  ) {
                    titleInputRef.current = '';
                    setTitleInput('');
                  }
                  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                    e.preventDefault();
                    flushOpenTitle(titleInputRef.current);
                    cmViewRef.current?.focus();
                  } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleSave('close');
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    if (isFormatMenuOpen) {
                      setIsFormatMenuOpen(false);
                      return;
                    }
                    handleCloseWindow();
                  }
                }}
                placeholder="Untitled Note (auto from first line if left blank)"
                aria-label="Open note title"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs font-medium text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
              />
            )}
          </div>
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

      {/* Quick Formatting Bar + Format Popover + Edit | Preview Toggle */}
      <div className="px-3 py-1 bg-zinc-900/30 border-b border-zinc-800/70 relative flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <div ref={formatMenuRef} className="relative shrink-0">
            <button
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                setIsProfileMenuOpen(false);
                setActiveBreadcrumbPath(null);
                setIsFormatMenuOpen(prev => !prev);
              }}
              aria-haspopup="menu"
              aria-expanded={isFormatMenuOpen}
              className={`px-2 py-1 rounded-md border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition ${
                isFormatMenuOpen
                  ? 'bg-cyan-600/20 border-cyan-500/50 text-cyan-200'
                  : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700/80 text-zinc-200 hover:text-white'
              }`}
              title="Open Rich Markdown Format & Insert Menu"
            >
              <Type size={12} className="text-cyan-400 shrink-0" />
              <span>Format</span>
              <ChevronDown
                size={11}
                className={`text-zinc-400 transition-transform duration-150 ${
                  isFormatMenuOpen ? 'rotate-180 text-cyan-300' : ''
                }`}
              />
            </button>

            {isFormatMenuOpen && (
              <div
                role="menu"
                aria-label="Rich Markdown Format Menu"
                className="absolute left-0 top-full mt-1.5 z-50 w-[396px] max-w-[calc(100vw-32px)] bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl p-2"
              >
                <div
                  className={`${
                    mode === 'overlay' ? 'max-h-[164px]' : 'max-h-[300px]'
                  } overflow-y-auto pr-0.5 space-y-2.5`}
                >
                  {formatMenuSections.map((section, sectionIdx) => (
                    <div
                      key={section.title}
                      className={sectionIdx > 0 ? 'pt-2 border-t border-zinc-800/80' : undefined}
                    >
                      <div className="px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        {section.title}
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        {section.items.map(item => (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            onMouseDown={e => e.preventDefault()}
                            onClick={item.onClick}
                            className="w-full px-2 py-1.5 rounded-md hover:bg-zinc-800 text-left text-xs text-zinc-200 hover:text-white flex items-center justify-between gap-2 transition duration-150"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              {item.icon}
                              <span className="truncate font-medium">{item.label}</span>
                            </span>
                            {item.hint && (
                              <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                                {item.hint}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onMouseDown={e => e.preventDefault()}
            onClick={handleTask}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center gap-1 whitespace-nowrap transition"
            title="Task Checkbox - [ ] (Ctrl+Shift+X)"
          >
            <CheckSquare size={12} />
            <span className="text-[11px]">Task</span>
          </button>
          <button
            type="button"
            onMouseDown={e => e.preventDefault()}
            onClick={handleDivider}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white text-xs flex items-center gap-1 whitespace-nowrap transition"
            title="Insert Horizontal Divider --- (;l; or Ctrl+Shift+-)"
            aria-label="Insert Horizontal Divider"
          >
            <Minus size={12} />
            <span className="text-[10px] font-mono hidden sm:inline">---</span>
          </button>
          <button
            type="button"
            onMouseDown={e => e.preventDefault()}
            onClick={handleTimestamp}
            className="px-1.5 py-1 rounded hover:bg-zinc-800 text-cyan-300 hover:text-cyan-200 text-xs flex items-center gap-1 whitespace-nowrap transition"
            title="Insert current timestamp [HH:MM]"
          >
            <Clock size={12} />
            <span className="text-[11px]">HH:MM</span>
          </button>
        </div>

        {/* Compact Edit | Preview Segmented Toggle */}
        <div className="inline-flex items-center p-0.5 bg-zinc-950 border border-zinc-800 rounded-md text-[11px] shrink-0">
          <button
            type="button"
            onClick={handleSwitchToEdit}
            className={`px-2 py-0.5 rounded font-medium flex items-center gap-1 transition ${
              viewMode === 'edit'
                ? 'bg-zinc-800 text-white'
                : 'text-zinc-400 hover:text-white'
            }`}
            title="Edit Markdown (Live Inline Formatting)"
          >
            <Edit3 size={11} />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={handleSwitchToPreview}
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

      {/* Live Inline Markdown Editor or Rendered Preview */}
      <div className="flex-1 min-h-0 p-2.5 flex flex-col">
        {captureMode === 'open' && !activeOpenNote ? (
          <div className="w-full h-full flex-1 bg-zinc-900/40 border border-dashed border-zinc-800 rounded-lg flex flex-col items-center justify-center p-4 text-center gap-2">
            <FileText size={22} className="text-cyan-400/80" />
            <div className="text-xs font-medium text-zinc-200">
              Select a note above to open and edit it live
            </div>
            <p className="text-[11px] text-zinc-500 max-w-[290px]">
              Edits sync back automatically to your vault with full table, checkbox, and Markdown support.
            </p>
            {!isOpenPickerOpen && (
              <button
                type="button"
                onMouseDown={e => e.stopPropagation()}
                onClick={() => setIsOpenPickerOpen(true)}
                className="mt-1 px-2.5 py-1 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium transition"
              >
                Browse Notes
              </button>
            )}
          </div>
        ) : viewMode === 'edit' ? (
          <div
            spellCheck={true}
            onClick={e => e.stopPropagation()}
            ref={el => {
              if (!el) return;
              const winEl = el as HTMLDivElement & { __nnLightboxBound?: boolean };
              if (winEl.__nnLightboxBound) return;
              winEl.__nnLightboxBound = true;
              el.addEventListener('notenotes:open-image-lightbox', evt => {
                const detail = (evt as CustomEvent<LightboxImageInfo>).detail;
                if (detail?.src) {
                  setEditLightboxImage(detail);
                }
              });
            }}
            className="w-full h-full flex-1 min-h-0 nn-quicknote-editor bg-zinc-900/40 border border-zinc-800/80 rounded-lg overflow-hidden focus-within:border-cyan-500 select-text"
          >
            <CodeMirror
              value={cmSeedBody}
              height="100%"
              theme={quickTheme}
              basicSetup={quickCmBasicSetup}
              extensions={cmExtensions}
              onCreateEditor={view => {
                cmViewRef.current = view;
                const pending = pendingCommandRef.current;
                pendingCommandRef.current = null;
                requestAnimationFrame(() => {
                  if (pending) {
                    pending(view);
                  } else if (
                    viewMode === 'edit' &&
                    !isOpenPickerOpen &&
                    !document.activeElement?.closest('.cm-nn-table-widget')
                  ) {
                    view.focus();
                  }
                });
              }}
              onChange={handleCmBodyChange}
              className="h-full"
            />
          </div>
        ) : (
          <div className="w-full h-full flex-1 overflow-y-auto bg-zinc-900/40 border border-zinc-800/80 rounded-lg p-3.5 select-text">
            {bodyInput.trim() ? (
              <MarkdownPreview
                compact
                content={bodyInput}
                onToggleCheckbox={togglePreviewTaskCheckbox}
                onToggleTableCheckbox={togglePreviewTableTaskCheckbox}
              />
            ) : (
              <div className="h-full flex items-center justify-center text-[11px] text-zinc-500">
                Nothing to preview yet — switch to Edit to write Markdown.
              </div>
            )}
          </div>
        )}
      </div>

      {/* Exact target folder confirmation badge / explicit destination picker */}
      <div className="px-3 py-1 bg-zinc-950/70 border-t border-zinc-800 text-[11px] text-zinc-400 flex items-center justify-between gap-2 shrink-0 relative">
        {captureMode === 'open' ? (
          activeOpenNote ? (
            <>
              <span className="truncate min-w-0 flex-1">
                Editing:{' '}
                <strong className="text-cyan-300 font-medium">
                  &lsquo;{getQuickNoteDisplayTitle(activeOpenNote)}&rsquo;
                </strong>
              </span>
              <div className="shrink-0">
                <FolderBreadcrumbPicker
                  notebooks={allNotebooks}
                  currentNotebook={activeOpenNote.notebook || ''}
                  onSelectNotebook={targetFolder => void handleMoveOpenNoteToFolder(targetFolder)}
                  onBrowseDirectory={handleSwitchOpenBrowseDirectory}
                  popoverPlacement="top"
                  popoverAlign="right"
                  triggerPrefix="Move / Saved in:"
                  triggerTitle="Switch directory or move this note"
                  emptyLabel="Root"
                  showParentInTrigger={false}
                  maxTriggerWidthClass="max-w-[225px]"
                  popoverAriaLabel="Switch directory or move opened note"
                  triggerClassName="px-2 py-0.5 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 hover:border-cyan-500/50 text-[11px] text-zinc-200"
                />
              </div>
            </>
          ) : (
            <span className="truncate">
              Browsing:{' '}
              <strong className="text-cyan-300 font-mono">
                {openBrowseFolder ? openBrowseFolder.split('/').pop() : 'Root / Inbox'}
              </strong>
            </span>
          )
        ) : (
          <span className="truncate">
            Saving to:{' '}
            <strong className="text-cyan-300 font-mono">
              {selectedFolder ? selectedFolder.split('/').pop() : 'Root / Inbox'}
            </strong>
            {selectedFolder && selectedFolder.includes('/') && (
              <span className="text-zinc-500 text-[10px] ml-1">({selectedFolder})</span>
            )}
          </span>
        )}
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
          ) : captureMode === 'open' ? (
            <span className="text-zinc-400 flex items-center gap-1 truncate">
              {openSaveStatus === 'saving' ? (
                <span className="text-cyan-300 truncate">Saving edits…</span>
              ) : openSaveStatus === 'unsaved' ? (
                <span className="text-amber-300 truncate">Syncing edits…</span>
              ) : activeOpenNote ? (
                <span className="text-emerald-400/90 flex items-center gap-1 truncate">
                  <Check size={12} className="shrink-0" />
                  <span className="truncate">Auto-saved · Ctrl+Enter to close</span>
                </span>
              ) : (
                <span className="text-zinc-500 truncate">Pick a note from your vault</span>
              )}
            </span>
          ) : (
            <span className="text-zinc-500 flex items-center gap-1 truncate" title="Hotstrings: ;l; ;hr; ;meet; ;tbl; ;date; ;time; · Ctrl+Enter to save">
              <Sparkles size={11} className="text-cyan-400 shrink-0" />
              <span className="truncate">Hotstrings (;l;, ;meet;, ;time;) · Ctrl+Enter</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {captureMode === 'open' ? (
            <>
              <button
                type="button"
                onMouseDown={e => e.stopPropagation()}
                onClick={() => setIsOpenPickerOpen(prev => !prev)}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium flex items-center gap-1 transition"
                title="Switch to another note"
              >
                <Search size={12} />
                <span>Switch Note</span>
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleSave('close')}
                className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                title="Flush edits and close (Ctrl+Enter)"
              >
                <Check size={12} />
                <span>Done</span>
              </button>
            </>
          ) : (
            <>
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
            </>
          )}
        </div>
      </div>
      <ImageLightboxModal
        image={editLightboxImage}
        onClose={() => setEditLightboxImage(null)}
      />
    </div>
  );
};
