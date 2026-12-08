import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import {
  Search,
  Pin,
  Trash2,
  Clock,
  Edit3,
  Eye,
  X,
  Plus,
  PanelRightOpen,
  PanelRightClose,
  Folder,
  Hash,
  RotateCcw,
  BarChart3,
  CheckSquare,
  Square,
  Lock,
  Unlock,
  MoreHorizontal,
  Copy,
  Download,
  Info,
  Printer,
  ArrowUpDown,
  PanelLeft,
  FolderTree,
  FolderInput,
  Sliders,
  Menu,
  Columns2,
  Check,
  Puzzle,
  Wand2,
} from 'lucide-react';
import { ResizeHandle } from './ResizeHandle';
import {
  AppThemePreset,
  CustomHotstring,
  DriveBackupStatus,
  EditorPreferences,
  HotstringMap,
  Note,
  NoteSortBy,
  OptionsModalTab,
  ProfileColorValue,
  ShortcutActionId,
  ShortcutMap,
  SyncChannelStatus,
  SyncConfig,
} from '../types/note';
import { RichMarkdownToolbar } from './RichMarkdownToolbar';
import { MarkdownEditor } from './MarkdownEditor';
import { MarkdownPreview } from './MarkdownPreview';
import { DualSyncStatusBar } from './DualSyncStatusBar';
import { applyRichMarkdownCommand } from '../services/markdownTools';
import { usePluginRuntime } from '../services/plugins/pluginManager';

function stripMarkdownPreview(raw: string): string {
  if (!raw) return '';
  // Slice first 500 chars before running regexes so large notes stay O(1)
  return raw
    .slice(0, 500)
    // Remove code fence delimiters while keeping concise inner text
    .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
    .replace(/~~~[a-zA-Z0-9_-]*\n?/g, '')
    // Replace images with alt text or omit
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => (alt && alt !== 'image' ? alt : ''))
    // Replace Markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Replace WikiLinks [[Page|Alias]] -> Alias or Page
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    // Strip line-leading Markdown tokens (headings, blockquotes, checkboxes, lists, horizontal rules)
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+\[[ xX]\]\s*|[-*+]\s+|\d+\.\s+|(?:---|\*\*\*|___)\s*$)/gm, '')
    // Strip inline formatting markers
    .replace(/(\*\*|__|~~|==|`)/g, '')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

interface NoteListItemProps {
  note: Note;
  isActive: boolean;
  isMultiSelected: boolean;
  dragNoteIds: string[];
  wordCount: number;
  onCardClick: (id: string, e: React.MouseEvent) => void;
  onCardContextMenu: (id: string, e: React.MouseEvent) => void;
  onToggleTodoCompleted: (id: string) => void;
  onRestoreNote: (id: string) => void;
  onDeleteNote: (id: string, permanent?: boolean) => void;
  onTogglePin: (id: string) => void;
}

const NoteListItem = React.memo<NoteListItemProps>(({
  note,
  isActive,
  isMultiSelected,
  dragNoteIds,
  wordCount,
  onCardClick,
  onCardContextMenu,
  onToggleTodoCompleted,
  onRestoreNote,
  onDeleteNote,
  onTogglePin,
}) => {
  const previewText = useMemo(() => stripMarkdownPreview(note.content), [note.content]);
  const formattedDate = useMemo(
    () => new Date(note.updatedAt).toLocaleDateString(),
    [note.updatedAt]
  );

  return (
    <div
      draggable={!note.trash}
      onDragStart={e => {
        if (note.trash) return;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-notenotes-note-ids', JSON.stringify(dragNoteIds));
      }}
      onClick={e => onCardClick(note.id, e)}
      onContextMenu={e => onCardContextMenu(note.id, e)}
      className={`p-3 cursor-pointer transition group select-none ${
        isMultiSelected
          ? 'bg-cyan-500/15 ring-1 ring-inset ring-cyan-500/45'
          : isActive
          ? 'bg-cyan-600/10 border-l-2 border-cyan-500 hover:bg-zinc-800/50'
          : 'hover:bg-zinc-800/50'
      }`}
    >
      <div className="flex items-center justify-between mb-1 gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {isMultiSelected && (
            <span
              className="w-3.5 h-3.5 rounded bg-cyan-500 text-white flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <Check size={10} />
            </span>
          )}
          {note.isTodo && (
            <button
              onClick={e => {
                e.stopPropagation();
                onToggleTodoCompleted(note.id);
              }}
              className="text-cyan-400 hover:text-cyan-300 shrink-0"
              title={note.todoCompleted ? 'Mark To-do Open' : 'Complete To-do'}
            >
              {note.todoCompleted ? <CheckSquare size={13} /> : <Square size={13} />}
            </button>
          )}
          {note.locked && <Lock size={11} className="text-amber-400 shrink-0" />}
          <span
            className={`text-xs font-semibold truncate ${
              note.isTodo && note.todoCompleted
                ? 'line-through text-zinc-500'
                : isActive || isMultiSelected
                ? 'text-cyan-400'
                : 'text-zinc-200'
            }`}
          >
            {note.title || 'Untitled'}
          </span>
        </div>
        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition shrink-0">
          {note.trash ? (
            <>
              <button
                onClick={e => {
                  e.stopPropagation();
                  onRestoreNote(note.id);
                }}
                className="p-1 hover:text-emerald-400 text-zinc-400"
                title="Restore Note"
              >
                <RotateCcw size={12} />
              </button>
              <button
                onClick={e => {
                  e.stopPropagation();
                  onDeleteNote(note.id, true);
                }}
                className="p-1 hover:text-red-400 text-zinc-400"
                title="Delete Permanently"
              >
                <Trash2 size={12} />
              </button>
            </>
          ) : (
            <>
              <button
                onClick={e => {
                  e.stopPropagation();
                  onTogglePin(note.id);
                }}
                className="p-1 hover:text-cyan-400 text-zinc-400"
                title="Pin Note"
              >
                <Pin size={12} className={note.pinned ? 'fill-cyan-400 text-cyan-400' : ''} />
              </button>
              <button
                onClick={e => {
                  e.stopPropagation();
                  onDeleteNote(note.id);
                }}
                className="p-1 hover:text-red-400 text-zinc-400"
                title="Move to Trash"
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
        </div>
      </div>
      <p className="text-[11px] text-zinc-400 line-clamp-2 mb-2">
        {previewText || 'No additional text'}
      </p>
      <div className="flex items-center justify-between text-[10px] text-zinc-500 gap-2">
        <span className="bg-zinc-800 px-1.5 py-0.5 rounded text-zinc-400 truncate max-w-[130px]">
          {note.notebook || 'All Notes'}
        </span>
        <span className="flex items-center gap-2 shrink-0 tabular-nums">
          <span>{wordCount}w</span>
          <span className="flex items-center gap-1">
            <Clock size={10} /> {formattedDate}
          </span>
        </span>
      </div>
    </div>
  );
});

interface EditorAreaProps {
  profileId?: string;
  notes: Note[];
  filteredNotes: Note[];
  notebooks: string[];
  selectedNotebook: string | null;
  includeSubnotebooks: boolean;
  setIncludeSubnotebooks: (val: boolean) => void;
  selectedTag: string | null;
  viewFilter: 'all' | 'pinned' | 'todos' | 'trash';
  activeNote: Note | null;
  activeNoteId: string;
  setActiveNoteId: (id: string) => void;
  openTabs: string[];
  setOpenTabs: React.Dispatch<React.SetStateAction<string[]>>;
  onCreateNote: (isTodo?: boolean) => void;
  onUpdateNote: (id: string, updates: Partial<Note>) => void;
  onDeleteNote: (id: string, permanent?: boolean) => void;
  onRestoreNote: (id: string) => void;
  onTrashNotesBatch?: (ids: string[]) => Promise<void>;
  onEmptyTrash: () => Promise<number> | void;
  onTogglePin: (id: string) => void;
  onToggleTodoType: (id: string) => void;
  onToggleTodoCompleted: (id: string) => void;
  onToggleLock: (id: string) => void;
  onDuplicateNote: (id: string) => void;
  onExportMarkdown: (note: Note) => void;
  onExportHtml: (note: Note) => void;
  onSelectNoteByTitle: (title: string) => void;
  selectedNoteIds?: string[];
  onChangeSelectedNoteIds?: React.Dispatch<React.SetStateAction<string[]>>;
  onOpenNoteMover?: (noteIds?: string[]) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  isNoteListOpen: boolean;
  onToggleNoteList: () => void;
  onToggleSidebar: () => void;
  isInspectorOpen: boolean;
  onToggleInspector: () => void;
  onToggleTask: (noteId: string, lineIndex: number) => void;
  onOpenStatsModal: () => void;
  onOpenOptionsModal: (tab?: OptionsModalTab) => void;
  onOpenNoteProperties: () => void;
  onOpenHistoryDrawer: () => void;
  onFlushVersionSnapshot: (noteId: string) => void;
  driveBackupStatus?: DriveBackupStatus;
  syncConfig?: SyncConfig;
  syncPaused?: boolean;
  onToggleSyncPaused?: () => void;
  activeProfileName?: string;
  activeProfileColor?: ProfileColorValue;
  activeTheme?: AppThemePreset;
  primarySync?: SyncChannelStatus;
  secondarySync?: SyncChannelStatus | null;
  nextAutoSyncAt?: number | null;
  isSyncing?: boolean;
  onPushPrimarySync?: () => void;
  onPushSecondarySync?: () => void;
  onToggleSecondarySyncPaused?: () => void;
  editorMode: 'edit' | 'split' | 'preview';
  setEditorMode: (m: 'edit' | 'split' | 'preview') => void;
  jumpToHeadingRequest?: { text: string; lineIndex: number; nonce: number } | null;
  isFindReplaceOpen: boolean;
  setIsFindReplaceOpen: React.Dispatch<React.SetStateAction<boolean>>;
  editorPrefs: EditorPreferences;
  onUpdateEditorPrefs: (next: EditorPreferences) => void;
  shortcuts: ShortcutMap;
  hotstrings: HotstringMap;
  customHotstrings: CustomHotstring[];
  onTriggerActionById: (id: ShortcutActionId) => void;
  noteListWidth?: number;
  onResizeNoteList?: (nextWidth: number) => void;
  onResetNoteListWidth?: () => void;
  splitRatio?: number;
  onResizeSplitRatio?: (nextPct: number) => void;
  onResetSplitRatio?: () => void;
  onRunPluginEditorAction?: (actionKey: string) => void;
  onRunPluginNoteTransformer?: (transformerKey: string, mode: 'apply' | 'export') => void;
}

export const EditorArea: React.FC<EditorAreaProps> = ({
  profileId = 'default',
  notes,
  filteredNotes,
  notebooks,
  selectedNotebook,
  includeSubnotebooks,
  setIncludeSubnotebooks,
  selectedTag,
  viewFilter,
  activeNote,
  activeNoteId,
  setActiveNoteId,
  openTabs,
  setOpenTabs,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onRestoreNote,
  onTrashNotesBatch,
  onEmptyTrash,
  onTogglePin,
  onToggleTodoType,
  onToggleTodoCompleted,
  onToggleLock,
  onDuplicateNote,
  onExportMarkdown,
  onExportHtml,
  onSelectNoteByTitle,
  selectedNoteIds = [],
  onChangeSelectedNoteIds,
  onOpenNoteMover,
  searchQuery,
  setSearchQuery,
  isNoteListOpen,
  onToggleNoteList,
  onToggleSidebar,
  isInspectorOpen,
  onToggleInspector,
  onToggleTask,
  onOpenStatsModal,
  onOpenOptionsModal,
  onOpenNoteProperties,
  onOpenHistoryDrawer,
  onFlushVersionSnapshot,
  driveBackupStatus: _driveBackupStatus,
  syncConfig,
  syncPaused: _syncPaused = false,
  onToggleSyncPaused,
  activeProfileName = 'main',
  activeProfileColor = 'cyan',
  activeTheme = 'dark',
  primarySync,
  secondarySync = null,
  nextAutoSyncAt = null,
  isSyncing = false,
  onPushPrimarySync,
  onPushSecondarySync,
  onToggleSecondarySyncPaused,
  editorMode,
  setEditorMode,
  jumpToHeadingRequest,
  isFindReplaceOpen,
  setIsFindReplaceOpen,
  editorPrefs,
  onUpdateEditorPrefs,
  shortcuts,
  hotstrings,
  customHotstrings,
  onTriggerActionById,
  noteListWidth = 300,
  onResizeNoteList,
  onResetNoteListWidth,
  splitRatio = 50,
  onResizeSplitRatio,
  onResetSplitRatio,
  onRunPluginEditorAction,
  onRunPluginNoteTransformer,
}) => {
  const pluginRuntime = usePluginRuntime();
  const [newTagInput, setNewTagInput] = useState<string>('');
  const [isAddingTag, setIsAddingTag] = useState<boolean>(false);
  const [showNoteMenu, setShowNoteMenu] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');
  const [replaceQuery, setReplaceQuery] = useState<string>('');
  const [confirmEmptyTarget, setConfirmEmptyTarget] = useState<'trash' | null>(null);
  const [contextMenu, setContextMenu] = useState<{ noteId: string; x: number; y: number } | null>(null);
  const selectionAnchorIdRef = useRef<string | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const noteListDragStartWidthRef = useRef<number>(noteListWidth);
  const splitDragStartRatioRef = useRef<number>(splitRatio);
  const splitDragContainerWidthRef = useRef<number>(0);

  useEffect(() => {
    if (!contextMenu) return;
    const handleClose = () => setContextMenu(null);
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('mousedown', handleClose);
    window.addEventListener('scroll', handleClose, true);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleClose);
      window.removeEventListener('scroll', handleClose, true);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [contextMenu]);

  const selectedNoteIdSet = useMemo(() => new Set(selectedNoteIds), [selectedNoteIds]);

  const handleNoteCardClick = React.useCallback(
    (noteId: string, e: React.MouseEvent) => {
      if ((e.ctrlKey || e.metaKey) && onChangeSelectedNoteIds) {
        e.preventDefault();
        onChangeSelectedNoteIds(prev => {
          if (prev.length === 0) {
            const activeInFiltered =
              activeNote &&
              activeNote.id !== noteId &&
              filteredNotes.some(n => n.id === activeNote.id);
            return activeInFiltered ? [activeNote.id, noteId] : [noteId];
          }
          return prev.includes(noteId) ? prev.filter(id => id !== noteId) : [...prev, noteId];
        });
        selectionAnchorIdRef.current = noteId;
        return;
      }

      if (e.shiftKey && onChangeSelectedNoteIds) {
        e.preventDefault();
        const anchorId = selectionAnchorIdRef.current || activeNote?.id || noteId;
        const anchorIdx = filteredNotes.findIndex(n => n.id === anchorId);
        const targetIdx = filteredNotes.findIndex(n => n.id === noteId);
        if (anchorIdx !== -1 && targetIdx !== -1) {
          const [start, end] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
          onChangeSelectedNoteIds(filteredNotes.slice(start, end + 1).map(n => n.id));
          return;
        }
      }

      if (selectedNoteIds.length > 0 && onChangeSelectedNoteIds) {
        onChangeSelectedNoteIds([]);
      }
      selectionAnchorIdRef.current = noteId;
      setActiveNoteId(noteId);
      if (!openTabs.includes(noteId)) {
        setOpenTabs(prev => [...prev, noteId]);
      }
    },
    [
      activeNote,
      filteredNotes,
      onChangeSelectedNoteIds,
      openTabs,
      selectedNoteIds.length,
      setActiveNoteId,
      setOpenTabs,
    ]
  );

  const handleNoteCardContextMenu = React.useCallback(
    (noteId: string, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const x =
        typeof window !== 'undefined' ? Math.min(e.clientX, Math.max(8, window.innerWidth - 220)) : e.clientX;
      const y =
        typeof window !== 'undefined' ? Math.min(e.clientY, Math.max(8, window.innerHeight - 230)) : e.clientY;
      setContextMenu({ noteId, x, y });
    },
    []
  );

  useEffect(() => {
    if (!jumpToHeadingRequest || (editorMode !== 'preview' && editorMode !== 'split') || !previewContainerRef.current) return;
    const targetNorm = jumpToHeadingRequest.text.trim().toLowerCase();
    const headings = Array.from(previewContainerRef.current.querySelectorAll('h1, h2, h3'));
    const matched = headings.find(el => (el.textContent || '').trim().toLowerCase() === targetNorm);
    if (matched) {
      matched.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [jumpToHeadingRequest, editorMode]);

  const [localTitle, setLocalTitle] = useState(activeNote?.title || '');
  const titleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLocalTitle(activeNote?.title || '');
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
  }, [activeNote?.id, activeNote?.title]);

  const flushTitle = (nextTitle: string) => {
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    if (activeNote && nextTitle !== activeNote.title) {
      onUpdateNote(activeNote.id, { title: nextTitle });
    }
  };

  const handleTitleChange = (newTitle: string) => {
    setLocalTitle(newTitle);
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
    }
    titleTimerRef.current = setTimeout(() => {
      if (activeNote && newTitle !== activeNote.title) {
        onUpdateNote(activeNote.id, { title: newTitle });
      }
    }, 400);
  };

  const activeWordStats = useMemo(() => {
    const text = activeNote?.content || '';
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    const charsNoSpaces = text.replace(/\s/g, '').length;
    const lines = text ? text.split('\n').length : 0;
    const readMin = words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));
    return { words, chars, charsNoSpaces, lines, readMin };
  }, [activeNote?.content]);

  // Memoize word counts per note rev so vault stats are O(1) cached lookups
  const noteWordCountMapRef = useRef<Map<string, { rev: number; words: number }>>(new Map());
  const vaultWordStats = useMemo(() => {
    const active = notes.filter(n => !n.trash);
    let totalWords = 0;
    const cacheMap = noteWordCountMapRef.current;
    for (const n of active) {
      const cached = cacheMap.get(n.id);
      if (cached && cached.rev === n.rev) {
        totalWords += cached.words;
      } else {
        const t = n.content.trim();
        const w = t ? t.split(/\s+/).length : 0;
        cacheMap.set(n.id, { rev: n.rev, words: w });
        totalWords += w;
      }
    }
    return { notesCount: active.length, words: totalWords };
  }, [notes]);

  const openNoteTab = (id: string) => {
    setActiveNoteId(id);
    if (!openTabs.includes(id)) {
      setOpenTabs(prev => [...prev, id]);
    }
    if (typeof window !== 'undefined' && window.innerWidth < 768 && isNoteListOpen) {
      onToggleNoteList();
    }
  };

  const closeTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    onFlushVersionSnapshot(id);
    const newTabs = openTabs.filter(t => t !== id);
    setOpenTabs(newTabs);
    if (activeNoteId === id && newTabs.length > 0) {
      setActiveNoteId(newTabs[newTabs.length - 1]);
    }
  };

  const listHeaderTitle =
    viewFilter === 'trash'
      ? 'Trash'
      : viewFilter === 'pinned'
      ? 'Pinned Notes'
      : viewFilter === 'todos'
      ? 'To-dos'
      : selectedNotebook
      ? selectedNotebook
      : selectedTag
      ? `#${selectedTag}`
      : 'All Notes';

  const handleAddTag = () => {
    if (!activeNote) return;
    const clean = newTagInput.trim().replace(/^#/, '');
    if (clean && !activeNote.tags.includes(clean)) {
      onUpdateNote(activeNote.id, { tags: [...activeNote.tags, clean] });
    }
    setNewTagInput('');
    setIsAddingTag(false);
  };

  const handleRemoveTag = (tagToRemove: string) => {
    if (!activeNote) return;
    onUpdateNote(activeNote.id, {
      tags: activeNote.tags.filter(t => t !== tagToRemove),
    });
  };

  const [visibleNotesLimit, setVisibleNotesLimit] = useState<number>(100);
  useEffect(() => {
    setVisibleNotesLimit(100);
  }, [viewFilter, searchQuery]);

  const getWordCountCached = (n: Note): number => {
    const cacheMap = noteWordCountMapRef.current;
    const cached = cacheMap.get(n.id);
    if (cached && cached.rev === n.rev) return cached.words;
    const t = n.content.trim();
    const w = t ? t.split(/\s+/).length : 0;
    cacheMap.set(n.id, { rev: n.rev, words: w });
    return w;
  };

  const handleReplaceOne = () => {
    if (!activeNote || !findQuery || activeNote.locked) return;
    const liveView = editorMode === 'edit' || editorMode === 'split' ? editorViewRef.current : null;
    const sourceContent = liveView ? liveView.state.doc.toString() : activeNote.content;
    const idx = sourceContent.toLowerCase().indexOf(findQuery.toLowerCase());
    if (idx === -1) return;
    if (liveView) {
      liveView.dispatch({
        changes: { from: idx, to: idx + findQuery.length, insert: replaceQuery },
        selection: { anchor: idx + replaceQuery.length },
      });
    }
    const next =
      sourceContent.slice(0, idx) +
      replaceQuery +
      sourceContent.slice(idx + findQuery.length);
    onUpdateNote(activeNote.id, { content: next });
  };

  const handleReplaceAll = () => {
    if (!activeNote || !findQuery || activeNote.locked) return;
    const liveView = editorMode === 'edit' || editorMode === 'split' ? editorViewRef.current : null;
    const sourceContent = liveView ? liveView.state.doc.toString() : activeNote.content;
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const next = sourceContent.replace(new RegExp(escaped, 'gi'), replaceQuery);
    if (liveView && next !== sourceContent) {
      liveView.dispatch({
        changes: { from: 0, to: liveView.state.doc.length, insert: next },
      });
    }
    onUpdateNote(activeNote.id, { content: next });
  };

  const findMatchCount = useMemo(() => {
    if (!isFindReplaceOpen || !activeNote || !findQuery) return 0;
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (activeNote.content.match(new RegExp(escaped, 'gi')) || []).length;
  }, [isFindReplaceOpen, activeNote, findQuery]);

  return (
    <div className="flex-1 flex h-full overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Notes List Pane (Middle Column on Desktop, Slide-over Drawer on <768px) */}
      {isNoteListOpen && (
        <>
          <div
            onClick={onToggleNoteList}
            className="md:hidden fixed inset-0 bg-black/60 z-20"
            aria-hidden="true"
          />
          <div
            style={{ '--notelist-width': `${noteListWidth}px` } as React.CSSProperties}
            className="fixed inset-y-0 left-0 z-30 md:relative md:inset-auto md:z-auto w-80 md:w-[var(--notelist-width)] max-w-[85vw] md:max-w-none overflow-hidden border-r border-zinc-800 flex flex-col bg-zinc-900 md:bg-zinc-900/50 shrink-0 shadow-2xl md:shadow-none"
          >
            <div className="h-[44px] px-3 border-b border-zinc-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <Folder size={14} className="text-cyan-400 shrink-0" />
                <span className="text-xs font-semibold text-white truncate" title={listHeaderTitle}>
                  {listHeaderTitle}
                </span>
                <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-400 shrink-0">
                  {filteredNotes.length}
                </span>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                {viewFilter === 'trash' && filteredNotes.length > 0 && (
                  confirmEmptyTarget === 'trash' ? (
                    <div className="flex items-center gap-1 mr-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmEmptyTarget(null);
                          void onEmptyTrash();
                        }}
                        className="px-2 py-0.5 bg-red-500/25 hover:bg-red-500/40 border border-red-500/40 text-red-200 rounded text-[11px] font-medium transition"
                        title="Permanently delete all trashed notes"
                      >
                        Confirm Empty
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmEmptyTarget(null)}
                        className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white"
                        title="Cancel"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmEmptyTarget('trash')}
                      className="px-2 py-1 mr-1 bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 rounded text-[11px] font-medium flex items-center gap-1 transition"
                      title="Empty Trash (permanently delete all notes in Trash)"
                    >
                      <Trash2 size={11} /> Empty Trash
                    </button>
                  )
                )}
                <button
                  onClick={() => onCreateNote(false)}
                  className="p-1 hover:bg-zinc-800 rounded text-cyan-400 hover:text-cyan-300"
                  title={`New Note (${shortcuts['note.newNote'] || 'Ctrl+N'})`}
                >
                  <Plus size={15} />
                </button>
                <button
                  onClick={() => onCreateNote(true)}
                  className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-cyan-400"
                  title={`New To-do (${shortcuts['note.newTodo'] || 'Ctrl+Shift+N'})`}
                >
                  <CheckSquare size={14} />
                </button>
                <button
                  onClick={onToggleNoteList}
                  className="md:hidden p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white ml-1"
                  title="Close Note List"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

          <div className="p-2.5 border-b border-zinc-800 space-y-2">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-2 text-zinc-500" />
              <input
                type="text"
                placeholder="Filter notes..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full bg-zinc-900 border border-zinc-700/60 rounded-lg pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
              />
            </div>

            {/* Sort Controls */}
            <div className="flex items-center justify-between text-[11px] text-zinc-400 gap-2">
              <div className="flex items-center gap-1 flex-1">
                <ArrowUpDown size={11} className="text-zinc-500 shrink-0" />
                <select
                  value={editorPrefs.sortBy}
                  onChange={e =>
                    onUpdateEditorPrefs({ ...editorPrefs, sortBy: e.target.value as NoteSortBy })
                  }
                  className="bg-zinc-900 border border-zinc-800 rounded px-1.5 py-0.5 text-[11px] text-zinc-300 focus:outline-none flex-1"
                  title="Sort notes by"
                >
                  <option value="updatedAt">Updated</option>
                  <option value="createdAt">Created</option>
                  <option value="title">Title</option>
                  <option value="words">Words</option>
                </select>
                <button
                  onClick={() =>
                    onUpdateEditorPrefs({
                      ...editorPrefs,
                      sortOrder: editorPrefs.sortOrder === 'desc' ? 'asc' : 'desc',
                    })
                  }
                  className="px-1.5 py-0.5 bg-zinc-900 border border-zinc-800 rounded text-[10px] hover:text-white"
                  title="Toggle sort direction"
                >
                  {editorPrefs.sortOrder === 'desc' ? 'Desc' : 'Asc'}
                </button>
              </div>

              {selectedNotebook && (
                <button
                  type="button"
                  onClick={() => setIncludeSubnotebooks(!includeSubnotebooks)}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium transition flex items-center gap-1 shrink-0 ${
                    includeSubnotebooks
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                  title={includeSubnotebooks ? 'Include Subfolders: ON (recursive)' : 'Include Subfolders: OFF (direct notes only)'}
                >
                  <FolderTree size={11} />
                  <span>Subfolders</span>
                </button>
              )}
              <button
                onClick={() => onOpenOptionsModal('options')}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-cyan-400"
                title={`NoteNotes Preferences & Shortcuts (${shortcuts['app.openOptions'] || 'Ctrl+,'})`}
              >
                <Sliders size={12} />
              </button>
            </div>
          </div>

          <div
            className={`flex-1 overflow-y-auto divide-y divide-zinc-800/40 ${
              selectedNoteIds.length > 0 && viewFilter !== 'trash' ? 'pb-16' : ''
            }`}
            onScroll={e => {
              const el = e.currentTarget;
              if (
                visibleNotesLimit < filteredNotes.length &&
                el.scrollHeight - el.scrollTop - el.clientHeight < 240
              ) {
                setVisibleNotesLimit(prev => Math.min(filteredNotes.length, prev + 100));
              }
            }}
          >
            {filteredNotes.length === 0 ? (
              <div className="p-8 text-center text-zinc-500 text-xs space-y-2">
                <p>No notes in {listHeaderTitle}</p>
                {viewFilter !== 'trash' && (
                  <button
                    onClick={() => onCreateNote(viewFilter === 'todos')}
                    className="bg-zinc-800 hover:bg-zinc-700 text-zinc-200 px-3 py-1.5 rounded-lg text-[11px] transition"
                  >
                    + Create {viewFilter === 'todos' ? 'To-do' : 'Note'} Here
                  </button>
                )}
              </div>
            ) : (
              <>
                {filteredNotes.slice(0, visibleNotesLimit).map(note => {
                  const isMultiSelected = selectedNoteIdSet.has(note.id);
                  const dragNoteIds =
                    isMultiSelected && selectedNoteIds.length > 1 ? selectedNoteIds : [note.id];
                  return (
                    <NoteListItem
                      key={note.id}
                      note={note}
                      isActive={activeNote?.id === note.id}
                      isMultiSelected={isMultiSelected}
                      dragNoteIds={dragNoteIds}
                      wordCount={getWordCountCached(note)}
                      onCardClick={handleNoteCardClick}
                      onCardContextMenu={handleNoteCardContextMenu}
                      onToggleTodoCompleted={onToggleTodoCompleted}
                      onRestoreNote={onRestoreNote}
                      onDeleteNote={onDeleteNote}
                      onTogglePin={onTogglePin}
                    />
                  );
                })}
                {visibleNotesLimit < filteredNotes.length && (
                  <div className="p-3 text-center">
                    <button
                      onClick={() =>
                        setVisibleNotesLimit(prev => Math.min(filteredNotes.length, prev + 150))
                      }
                      className="text-[11px] text-cyan-400 hover:text-cyan-300 px-3 py-1.5 rounded-lg bg-zinc-800/70 hover:bg-zinc-800 transition"
                    >
                      Show more ({filteredNotes.length - visibleNotesLimit} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Multi-Select Floating Bulk Action Bar */}
          {selectedNoteIds.length > 0 && viewFilter !== 'trash' && (
            <div
              role="region"
              aria-label="Bulk note actions"
              className="absolute bottom-3 inset-x-2.5 z-20 flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl bg-zinc-900 border border-zinc-700/90 shadow-2xl text-[11px]"
            >
              <span className="font-semibold text-white tabular-nums truncate">
                {selectedNoteIds.length} note{selectedNoteIds.length === 1 ? '' : 's'} selected
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenNoteMover?.(selectedNoteIds)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium transition whitespace-nowrap shrink-0"
                  title={`Move selected notes to folder (${shortcuts['note.moveToFolder'] || 'Ctrl+Shift+M'})`}
                >
                  <FolderInput size={12} />
                  <span>Move to Folder</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targets = [...selectedNoteIds];
                    onChangeSelectedNoteIds?.([]);
                    if (onTrashNotesBatch) {
                      void onTrashNotesBatch(targets);
                    } else {
                      targets.forEach(id => onDeleteNote(id));
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-800 hover:bg-red-600/20 border border-zinc-700 hover:border-red-500/40 text-red-400 font-medium transition whitespace-nowrap shrink-0"
                  title="Move selected notes to Trash"
                >
                  <Trash2 size={12} />
                  <span>Move to Trash</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSelectedNoteIds?.([])}
                  className="px-2 py-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition whitespace-nowrap shrink-0"
                  title="Clear selection (Esc)"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          {/* Note Card Context Menu */}
          {contextMenu && (() => {
            const targetNote = filteredNotes.find(n => n.id === contextMenu.noteId);
            if (!targetNote) return null;
            const targetIds =
              selectedNoteIdSet.has(targetNote.id) && selectedNoteIds.length > 1
                ? selectedNoteIds
                : [targetNote.id];
            const isMultiTarget = targetIds.length > 1;
            return (
              <div
                onMouseDown={e => e.stopPropagation()}
                style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
                className="fixed z-[80] w-52 bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl py-1 text-xs"
              >
                {!targetNote.trash && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        onOpenNoteMover?.(targetIds);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center justify-between text-zinc-200"
                    >
                      <span className="flex items-center gap-2">
                        <FolderInput size={13} className="text-cyan-400" />
                        {isMultiTarget ? `Move ${targetIds.length} to Folder…` : 'Move to Folder…'}
                      </span>
                      <span className="text-[10px] text-zinc-500 font-mono">
                        {shortcuts['note.moveToFolder'] || 'Ctrl+Shift+M'}
                      </span>
                    </button>
                    {!isMultiTarget && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setContextMenu(null);
                            onTogglePin(targetNote.id);
                          }}
                          className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
                        >
                          <Pin size={13} />
                          {targetNote.pinned ? 'Unpin Note' : 'Pin Note'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setContextMenu(null);
                            onDuplicateNote(targetNote.id);
                          }}
                          className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
                        >
                          <Copy size={13} />
                          Duplicate Note
                        </button>
                      </>
                    )}
                    <div className="my-1 border-t border-zinc-800" />
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        if (isMultiTarget) {
                          onChangeSelectedNoteIds?.([]);
                          if (onTrashNotesBatch) void onTrashNotesBatch(targetIds);
                          else targetIds.forEach(id => onDeleteNote(id));
                        } else {
                          onDeleteNote(targetNote.id);
                        }
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-red-500/10 flex items-center gap-2 text-red-400"
                    >
                      <Trash2 size={13} />
                      {isMultiTarget ? `Move ${targetIds.length} to Trash` : 'Move to Trash'}
                    </button>
                  </>
                )}
                {targetNote.trash && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        onRestoreNote(targetNote.id);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-emerald-400"
                    >
                      <RotateCcw size={13} /> Restore Note
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        onDeleteNote(targetNote.id, true);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-red-500/10 flex items-center gap-2 text-red-400"
                    >
                      <Trash2 size={13} /> Delete Permanently
                    </button>
                  </>
                )}
              </div>
            );
          })()}
          </div>
          {onResizeNoteList && (
            <ResizeHandle
              ariaLabel="Resize note list pane"
              title="Drag to resize note list · Double-click to reset (300px)"
              onDragStart={() => {
                noteListDragStartWidthRef.current = noteListWidth;
              }}
              onDrag={(deltaX) => {
                onResizeNoteList(noteListDragStartWidthRef.current + deltaX);
              }}
              onDoubleClick={onResetNoteListWidth}
            />
          )}
        </>
      )}

      {/* Editor & Preview Pane */}
      <div className="flex-1 min-w-0 flex flex-col h-full bg-zinc-950 overflow-hidden">
        {/* Tabs Bar — Exact 44px height with continuous 1px bottom border */}
        <div className="h-[44px] bg-zinc-900 border-b border-zinc-800 flex items-center overflow-x-auto px-2 gap-1 shrink-0">
          <button
            onClick={onToggleSidebar}
            className="md:hidden p-1.5 rounded-lg shrink-0 text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
            title="Open Notebooks Menu"
          >
            <Menu size={15} />
          </button>
          <button
            onClick={onToggleNoteList}
            className={`p-1.5 rounded-lg mr-1 shrink-0 transition ${
              isNoteListOpen ? 'text-zinc-400 hover:text-white hover:bg-zinc-800' : 'text-cyan-400 bg-zinc-800'
            }`}
            title={`Toggle Note List (${shortcuts['app.toggleNoteList'] || 'Alt+L'})`}
          >
            <PanelLeft size={14} />
          </button>

          {openTabs.map(tabId => {
            const n = notes.find(item => item.id === tabId);
            if (!n) return null;
            const isActive = activeNoteId === tabId;
            return (
              <div
                key={tabId}
                onClick={() => setActiveNoteId(tabId)}
                onMouseDown={e => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={e => {
                  if (e.button === 1) closeTab(tabId, e);
                }}
                title={`${n.title || 'Untitled'} (middle-click to close)`}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-t-lg text-xs cursor-pointer border-t-2 transition shrink-0 ${
                  isActive
                    ? 'bg-zinc-950 border-cyan-500 text-white font-medium'
                    : 'bg-zinc-900/60 border-transparent text-zinc-400 hover:bg-zinc-800/80'
                }`}
              >
                {n.isTodo && (
                  <span className="text-cyan-400">
                    {n.todoCompleted ? <CheckSquare size={11} /> : <Square size={11} />}
                  </span>
                )}
                <span className="truncate max-w-[120px]">{n.title || 'Untitled'}</span>
                <button
                  onClick={e => closeTab(tabId, e)}
                  className="p-0.5 hover:bg-zinc-800 rounded-full text-zinc-500 hover:text-zinc-200"
                  title="Close tab"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {openTabs.length === 0 && <div className="text-xs text-zinc-500 px-2">No open tabs</div>}
        </div>

        {/* Toolbar & Note Metadata Bar */}
        {activeNote && (
          <div className="px-3 sm:px-4 py-2.5 bg-zinc-900/40 border-b border-zinc-800 space-y-2 shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-1 min-w-[180px]">
                {activeNote.isTodo && (
                  <button
                    onClick={() => onToggleTodoCompleted(activeNote.id)}
                    className="text-cyan-400 hover:text-cyan-300 shrink-0"
                    title={`Toggle To-do Done (${shortcuts['note.toggleTodoDone'] || 'Ctrl+Alt+Enter'})`}
                  >
                    {activeNote.todoCompleted ? <CheckSquare size={20} /> : <Square size={20} />}
                  </button>
                )}
                <input
                  type="text"
                  value={localTitle}
                  disabled={Boolean(activeNote.locked)}
                  spellCheck={editorPrefs.spellCheck !== false}
                  onChange={e => handleTitleChange(e.target.value)}
                  onBlur={() => flushTitle(localTitle)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      flushTitle(localTitle);
                    }
                  }}
                  placeholder="Note Title..."
                  className={`bg-transparent font-bold text-base sm:text-lg text-white focus:outline-none flex-1 min-w-0 placeholder-zinc-600 ${
                    activeNote.isTodo && activeNote.todoCompleted ? 'line-through text-zinc-400' : ''
                  }`}
                />
              </div>

              <div className="flex items-center flex-wrap gap-1.5 shrink-0 relative">
                {activeNote.trash && (
                  <button
                    onClick={() => onRestoreNote(activeNote.id)}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 text-xs flex items-center gap-1 transition"
                  >
                    <RotateCcw size={13} /> Restore
                  </button>
                )}

                <button
                  onClick={onOpenHistoryDrawer}
                  className="px-2.5 py-1.5 rounded-lg border border-zinc-700/60 bg-zinc-900 text-zinc-300 hover:text-cyan-300 hover:border-cyan-500/50 text-xs flex items-center gap-1.5 transition"
                  title="Version History & Diffs"
                >
                  <Clock size={14} />
                  <span>Version History</span>
                </button>

                <button
                  onClick={() => onToggleLock(activeNote.id)}
                  className={`p-1.5 rounded-lg border transition ${
                    activeNote.locked
                      ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                      : 'bg-zinc-900 border-zinc-700/60 text-zinc-400 hover:text-white'
                  }`}
                  title={`${activeNote.locked ? 'Unlock Note' : 'Lock Note (Read-Only)'} (${shortcuts['note.toggleLock'] || 'Alt+Shift+L'})`}
                >
                  {activeNote.locked ? <Lock size={14} /> : <Unlock size={14} />}
                </button>

                <button
                  onClick={onOpenNoteProperties}
                  className="p-1.5 rounded-lg border border-zinc-700/60 bg-zinc-900 text-zinc-400 hover:text-white transition"
                  title={`Note Properties (${shortcuts['note.properties'] || 'Alt+Enter'})`}
                >
                  <Info size={14} />
                </button>

                <div className="flex bg-zinc-900 border border-zinc-700/60 rounded-lg p-0.5 text-xs">
                  <button
                    onClick={() => setEditorMode('edit')}
                    className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition ${
                      editorMode === 'edit' ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                    title={`Live Markdown Edit Mode (${shortcuts['app.cycleLayout'] || 'Ctrl+L'})`}
                  >
                    <Edit3 size={13} /> Edit
                  </button>
                  <button
                    onClick={() => setEditorMode('split')}
                    className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition ${
                      editorMode === 'split' ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                    title={`Split Edit & Preview Mode (${shortcuts['app.cycleLayout'] || 'Ctrl+L'})`}
                  >
                    <Columns2 size={13} /> Split
                  </button>
                  <button
                    onClick={() => setEditorMode('preview')}
                    className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition ${
                      editorMode === 'preview' ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                    title={`Preview Read Mode (${shortcuts['app.cycleLayout'] || 'Ctrl+L'})`}
                  >
                    <Eye size={13} /> Preview
                  </button>
                </div>

                {/* Note Options Dropdown */}
                <button
                  onClick={() => setShowNoteMenu(prev => !prev)}
                  className="p-1.5 rounded-lg border border-zinc-700/60 bg-zinc-900 text-zinc-400 hover:text-white transition"
                  title="More Note Options"
                >
                  <MoreHorizontal size={15} />
                </button>

                {showNoteMenu && (
                  <div
                    onMouseLeave={() => setShowNoteMenu(false)}
                    className="absolute right-0 top-10 w-60 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl py-1.5 z-40 text-xs"
                  >
                    <button
                      onClick={() => {
                        onToggleTodoType(activeNote.id);
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
                    >
                      <CheckSquare size={13} className="text-cyan-400" />
                      {activeNote.isTodo ? 'Convert to Regular Note' : 'Convert to To-do Note'}
                    </button>
                    <button
                      onClick={() => {
                        setShowNoteMenu(false);
                        onOpenNoteMover?.([activeNote.id]);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center justify-between text-zinc-200"
                    >
                      <span className="flex items-center gap-2"><FolderInput size={13} className="text-cyan-400" /> Move to Folder…</span>
                      <span className="text-[10px] text-zinc-500 font-mono">{shortcuts['note.moveToFolder'] || 'Ctrl+Shift+M'}</span>
                    </button>
                    <button
                      onClick={() => {
                        onDuplicateNote(activeNote.id);
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center justify-between text-zinc-200"
                    >
                      <span className="flex items-center gap-2"><Copy size={13} /> Duplicate Note</span>
                      <span className="text-[10px] text-zinc-500 font-mono">{shortcuts['note.duplicate']}</span>
                    </button>
                    <button
                      onClick={() => {
                        onTogglePin(activeNote.id);
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center justify-between text-zinc-200"
                    >
                      <span className="flex items-center gap-2"><Pin size={13} /> {activeNote.pinned ? 'Unpin Note' : 'Pin Note'}</span>
                      <span className="text-[10px] text-zinc-500 font-mono">{shortcuts['note.togglePin']}</span>
                    </button>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(`[[${activeNote.title}]]`);
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
                    >
                      <Copy size={13} /> Copy Internal [[WikiLink]]
                    </button>
                    <div className="my-1 border-t border-zinc-800" />
                    <button
                      onClick={() => {
                        onExportMarkdown(activeNote);
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center justify-between text-zinc-200"
                    >
                      <span className="flex items-center gap-2"><Download size={13} /> Export Markdown (.md)</span>
                      <span className="text-[10px] text-zinc-500 font-mono">{shortcuts['note.exportMarkdown']}</span>
                    </button>
                    <button
                      onClick={() => {
                        onExportHtml(activeNote);
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
                    >
                      <Download size={13} /> Export HTML (.html)
                    </button>
                    <button
                      onClick={() => {
                        setShowNoteMenu(false);
                        window.print();
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
                    >
                      <Printer size={13} /> Print / Save PDF
                    </button>
                    {pluginRuntime.communityPluginsEnabled &&
                      (pluginRuntime.editorActions.length > 0 || pluginRuntime.noteTransformers.length > 0) && (
                        <>
                          <div className="my-1 border-t border-zinc-800" />
                          <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                            Plugin Hooks
                          </div>
                          {pluginRuntime.editorActions.map(action => (
                            <button
                              key={action.key}
                              type="button"
                              onClick={() => {
                                setShowNoteMenu(false);
                                onRunPluginEditorAction?.(action.key);
                              }}
                              className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center justify-between gap-2 text-zinc-200"
                            >
                              <span className="flex items-center gap-2 truncate">
                                <Puzzle size={13} className="text-cyan-400 shrink-0" />
                                <span className="truncate">{action.label}</span>
                              </span>
                              {action.shortcut && (
                                <span className="text-[10px] text-zinc-500 font-mono shrink-0">{action.shortcut}</span>
                              )}
                            </button>
                          ))}
                          {pluginRuntime.noteTransformers.map(tr => (
                            <div
                              key={tr.key}
                              className="w-full px-3 py-1.5 hover:bg-zinc-800 flex items-center justify-between gap-1 text-zinc-200"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setShowNoteMenu(false);
                                  onRunPluginNoteTransformer?.(tr.key, 'apply');
                                }}
                                className="flex-1 text-left flex items-center gap-2 truncate"
                                title={`Apply "${tr.label}" to note`}
                              >
                                <Wand2 size={13} className="text-cyan-400 shrink-0" />
                                <span className="truncate">{tr.label}</span>
                              </button>
                              <button
                                type="button"
                                onClick={e => {
                                  e.stopPropagation();
                                  setShowNoteMenu(false);
                                  onRunPluginNoteTransformer?.(tr.key, 'export');
                                }}
                                className="p-1 rounded hover:bg-zinc-700 text-zinc-400 hover:text-white shrink-0"
                                title={`Export transformed Markdown (${tr.label})`}
                              >
                                <Download size={12} />
                              </button>
                            </div>
                          ))}
                        </>
                      )}
                    <div className="my-1 border-t border-zinc-800" />
                    <button
                      onClick={() => {
                        onOpenNoteProperties();
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center justify-between text-zinc-200"
                    >
                      <span className="flex items-center gap-2"><Info size={13} /> Properties & History</span>
                      <span className="text-[10px] text-zinc-500 font-mono">{shortcuts['note.properties']}</span>
                    </button>
                    <button
                      onClick={() => {
                        onDeleteNote(activeNote.id);
                        setShowNoteMenu(false);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-red-500/10 flex items-center gap-2 text-red-400"
                    >
                      <Trash2 size={13} /> Move to Trash
                    </button>
                  </div>
                )}

                <button
                  onClick={onToggleInspector}
                  className={`p-1.5 rounded-lg border border-zinc-700/60 transition ${
                    isInspectorOpen
                      ? 'bg-cyan-600 text-white border-cyan-500'
                      : 'bg-zinc-900 text-zinc-400 hover:text-white'
                  }`}
                  title={`Toggle Inspector (${shortcuts['app.toggleInspector'] || 'Alt+I'})`}
                >
                  {isInspectorOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
                </button>
              </div>
            </div>

            {/* Notebook Assignment, Quick Mover, Tags & Due Date Row */}
            <div className="flex items-center flex-wrap gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 bg-zinc-900 border border-zinc-800 rounded-md px-2 py-1">
                <Folder size={12} className="text-cyan-400" />
                <select
                  value={activeNote.notebook || ''}
                  onChange={e => onUpdateNote(activeNote.id, { notebook: e.target.value })}
                  className="bg-transparent text-zinc-300 focus:outline-none cursor-pointer"
                  title="Move note to notebook"
                >
                  <option value="" className="bg-zinc-900 text-zinc-400">
                    All Notes (Uncategorized)
                  </option>
                  {notebooks.map(nb => (
                    <option key={nb} value={nb} className="bg-zinc-900 text-zinc-200">
                      {nb}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => onOpenNoteMover?.([activeNote.id])}
                  className="ml-1 pl-1.5 border-l border-zinc-700/80 text-zinc-400 hover:text-cyan-400 flex items-center gap-1 transition whitespace-nowrap shrink-0"
                  title={`Fast Note Mover (${shortcuts['note.moveToFolder'] || 'Ctrl+Shift+M'})`}
                >
                  <FolderInput size={11} />
                  <span>Move…</span>
                </button>
              </div>

              {activeNote.isTodo && activeNote.todoDue && (
                <span className="text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-md tabular-nums">
                  Due: {new Date(activeNote.todoDue).toLocaleString()}
                </span>
              )}

              {activeNote.locked && (
                <span className="text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-md flex items-center gap-1">
                  <Lock size={10} /> Read-Only
                </span>
              )}

              <div className="flex items-center flex-wrap gap-1.5">
                {activeNote.tags.map(tag => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 bg-zinc-800/80 text-zinc-300 px-2 py-0.5 rounded-md"
                  >
                    <Hash size={10} className="text-cyan-400" />
                    {tag}
                    <button
                      onClick={() => handleRemoveTag(tag)}
                      className="text-zinc-500 hover:text-red-400 ml-0.5"
                      title="Remove tag"
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}

                {isAddingTag ? (
                  <input
                    type="text"
                    autoFocus
                    placeholder="tag name..."
                    value={newTagInput}
                    onChange={e => setNewTagInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleAddTag();
                      if (e.key === 'Escape') {
                        setIsAddingTag(false);
                        setNewTagInput('');
                      }
                    }}
                    onBlur={handleAddTag}
                    className="bg-zinc-900 border border-cyan-500 rounded px-2 py-0.5 text-[11px] text-white w-24 focus:outline-none"
                  />
                ) : (
                  <button
                    onClick={() => setIsAddingTag(true)}
                    className="inline-flex items-center gap-1 text-zinc-500 hover:text-cyan-400 px-1.5 py-0.5 rounded hover:bg-zinc-800/60 transition"
                  >
                    <Plus size={10} /> Add tag
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Rich Markdown Toolbar */}
        {activeNote && editorPrefs.showRichToolbar && (editorMode === 'edit' || editorMode === 'split') && (
          <RichMarkdownToolbar
            shortcuts={shortcuts}
            hotstrings={hotstrings}
            disabled={Boolean(activeNote.locked)}
            onCommand={(cmd, opts) => applyRichMarkdownCommand(editorViewRef.current, cmd, opts)}
            onOpenShortcutsModal={() => onOpenOptionsModal('hotkeys')}
            showFindReplace={isFindReplaceOpen}
            onToggleFindReplace={() => setIsFindReplaceOpen(prev => !prev)}
            pluginActions={pluginRuntime.communityPluginsEnabled ? pluginRuntime.editorActions : []}
            onRunPluginAction={onRunPluginEditorAction}
          />
        )}

        {/* In-Note Find & Replace Bar */}
        {activeNote && isFindReplaceOpen && (
          <div className="px-4 py-2 bg-zinc-900/90 border-b border-zinc-800 flex flex-wrap items-center gap-2 text-xs shrink-0">
            <input
              type="text"
              autoFocus
              placeholder="Find in note..."
              value={findQuery}
              onChange={e => setFindQuery(e.target.value)}
              className="bg-zinc-950 border border-zinc-700 rounded px-2.5 py-1 text-white w-44 focus:outline-none focus:border-cyan-500"
            />
            <span className="text-[11px] text-zinc-400 tabular-nums w-16">
              {findQuery ? `${findMatchCount} match` : ''}
            </span>
            <input
              type="text"
              placeholder="Replace with..."
              value={replaceQuery}
              onChange={e => setReplaceQuery(e.target.value)}
              className="bg-zinc-950 border border-zinc-700 rounded px-2.5 py-1 text-white w-44 focus:outline-none focus:border-cyan-500"
            />
            <button
              onClick={handleReplaceOne}
              disabled={!findQuery || Boolean(activeNote.locked)}
              className="px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 rounded text-zinc-200"
            >
              Replace
            </button>
            <button
              onClick={handleReplaceAll}
              disabled={!findQuery || Boolean(activeNote.locked)}
              className="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 rounded text-white"
            >
              Replace All
            </button>
            <button
              onClick={() => setIsFindReplaceOpen(false)}
              className="p-1 text-zinc-400 hover:text-white ml-auto"
              title="Close Find & Replace"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Single / Split Live Editor & Preview Area */}
        <div className="flex-1 flex flex-col overflow-hidden relative">
          {activeNote ? (() => {
            const renderPreview = () => (
              <div
                ref={previewContainerRef}
                className="w-full h-full overflow-y-auto p-4 sm:p-8 bg-zinc-950 select-text"
              >
                <div
                  className={`${
                    editorPrefs.editorFont === 'mono' ? 'font-mono' : 'font-sans'
                  } ${
                    editorPrefs.editorWidth === 'full' ? 'max-w-none' : 'max-w-[720px] mx-auto'
                  }`}
                  style={{ fontSize: `${editorPrefs.fontSize}px` }}
                >
                  <MarkdownPreview
                    content={activeNote.content}
                    noteId={activeNote.id}
                    noteTitle={activeNote.title}
                    onSelectWikiLink={onSelectNoteByTitle}
                    onToggleCheckbox={(currentTaskIdx) => {
                      const lines = activeNote.content.split('\n');
                      let seen = 0;
                      for (let i = 0; i < lines.length; i++) {
                        if (/^\s*[-*+]\s+\[[ xX]\]/.test(lines[i])) {
                          if (seen === currentTaskIdx) {
                            onToggleTask(activeNote.id, i);
                            break;
                          }
                          seen++;
                        }
                      }
                    }}
                  />
                </div>
              </div>
            );

            if (editorMode === 'edit') {
              return (
                <MarkdownEditor
                  key={`${profileId}:${activeNote.id}`}
                  noteId={activeNote.id}
                  value={activeNote.content}
                  locked={Boolean(activeNote.locked)}
                  editorPrefs={editorPrefs}
                  shortcuts={shortcuts}
                  hotstrings={hotstrings}
                  customHotstrings={customHotstrings}
                  jumpToHeadingRequest={jumpToHeadingRequest}
                  editorViewRef={editorViewRef}
                  onChange={val => onUpdateNote(activeNote.id, { content: val })}
                  onTriggerActionById={onTriggerActionById}
                />
              );
            }

            if (editorMode === 'preview') {
              return renderPreview();
            }

            return (
              <div
                ref={splitContainerRef}
                style={{ '--split-ratio': `${splitRatio}%` } as React.CSSProperties}
                className="flex-1 flex flex-col md:flex-row h-full w-full overflow-hidden"
              >
                <div className="w-full md:w-[var(--split-ratio)] h-1/2 md:h-full min-w-0 shrink-0 overflow-hidden border-b md:border-b-0 border-zinc-800 flex flex-col">
                  <MarkdownEditor
                    key={`${profileId}:${activeNote.id}`}
                    noteId={activeNote.id}
                    value={activeNote.content}
                    locked={Boolean(activeNote.locked)}
                    editorPrefs={editorPrefs}
                    shortcuts={shortcuts}
                    hotstrings={hotstrings}
                    customHotstrings={customHotstrings}
                    jumpToHeadingRequest={jumpToHeadingRequest}
                    editorViewRef={editorViewRef}
                    onChange={val => onUpdateNote(activeNote.id, { content: val })}
                    onTriggerActionById={onTriggerActionById}
                  />
                </div>
                <ResizeHandle
                  variant="divider"
                  ariaLabel="Resize split editor and preview panes"
                  title="Drag to resize split · Double-click to reset (50%)"
                  onDragStart={() => {
                    splitDragStartRatioRef.current = splitRatio;
                    splitDragContainerWidthRef.current =
                      splitContainerRef.current?.getBoundingClientRect().width || 0;
                  }}
                  onDrag={(deltaX) => {
                    const totalWidth = splitDragContainerWidthRef.current;
                    if (!onResizeSplitRatio || totalWidth <= 0) return;
                    const deltaPct = (deltaX / totalWidth) * 100;
                    onResizeSplitRatio(splitDragStartRatioRef.current + deltaPct);
                  }}
                  onDoubleClick={onResetSplitRatio}
                />
                <div className="flex-1 min-w-0 h-1/2 md:h-full overflow-hidden">
                  {renderPreview()}
                </div>
              </div>
            );
          })() : (
            <div className="flex-1 flex flex-col items-center justify-center text-zinc-500 gap-3">
              <p>No note selected</p>
              <button onClick={() => onCreateNote(false)} className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs px-4 py-2 rounded-lg">
                Create Note
              </button>
            </div>
          )}
        </div>

        {/* Bottom Word & Vault Status Bar */}
        <div className="h-7 px-3 bg-zinc-900/90 border-t border-zinc-800 flex items-center justify-between gap-2 text-[11px] text-zinc-400 shrink-0 select-none tabular-nums">
          <div className="flex items-center gap-2.5 min-w-0 truncate">
            {activeNote ? (
              <>
                <span className="text-zinc-200 font-medium shrink-0">{activeWordStats.words.toLocaleString()} words</span>
                <span aria-hidden="true" className="text-zinc-600 hidden xl:inline">·</span>
                <span className="hidden xl:inline truncate">
                  {activeWordStats.chars.toLocaleString()} chars ({activeWordStats.charsNoSpaces.toLocaleString()} no spaces)
                </span>
                <span aria-hidden="true" className="text-zinc-600 hidden lg:inline">·</span>
                <span className="hidden lg:inline shrink-0">{activeWordStats.lines.toLocaleString()} lines</span>
                <span aria-hidden="true" className="text-zinc-600 hidden md:inline">·</span>
                <span className="hidden md:inline shrink-0">~{activeWordStats.readMin} min read</span>
              </>
            ) : (
              <span>No note selected</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {primarySync && (
              <DualSyncStatusBar
                profileId={profileId}
                activeProfileName={activeProfileName}
                activeProfileColor={activeProfileColor}
                activeTheme={activeTheme}
                primarySync={primarySync}
                secondarySync={secondarySync}
                syncConfig={syncConfig}
                nextAutoSyncAt={nextAutoSyncAt}
                isSyncing={isSyncing}
                onPushPrimary={() => onPushPrimarySync?.()}
                onPushSecondary={() => onPushSecondarySync?.()}
                onTogglePrimaryPaused={() => onToggleSyncPaused?.()}
                onToggleSecondaryPaused={() => onToggleSecondarySyncPaused?.()}
                onOpenSyncSettings={() => onOpenOptionsModal('sync')}
              />
            )}
            <button
              onClick={onOpenStatsModal}
              className="flex items-center gap-1.5 text-zinc-400 hover:text-cyan-400 transition shrink-0 border-l border-zinc-800 pl-2"
              title={`Open Vault Statistics (${shortcuts['app.vaultStats'] || 'Alt+S'})`}
            >
              <BarChart3 size={12} className="text-cyan-400" />
              <span>
                <span className="hidden xl:inline">Vault: </span>
                {vaultWordStats.notesCount} notes · {vaultWordStats.words.toLocaleString()} words
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
