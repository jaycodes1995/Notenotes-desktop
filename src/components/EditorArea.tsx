import React, { useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Search,
  Pin,
  Trash2,
  Clock,
  Edit3,
  Eye,
  Columns,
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
  Sliders,
  Menu,
  Cloud,
  RefreshCw,
} from 'lucide-react';
import {
  CustomHotstring,
  DriveBackupStatus,
  EditorPreferences,
  HotstringMap,
  Note,
  NoteSortBy,
  ShortcutActionId,
  ShortcutMap,
} from '../types/note';
import { RichMarkdownToolbar } from './RichMarkdownToolbar';
import { applyRichMarkdownCommand, remarkJoplinExtensions, RichMarkdownCommand } from '../services/markdownTools';
import { matchesShortcut } from '../services/shortcuts';
import {
  buildNoteImageUri,
  extractImageIdFromUri,
  getCachedImageObjectUrl,
  isSupportedImageFile,
  resolveImageUrl,
  saveImageBlob,
} from '../services/storage/imageStore';

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml);base64,/i;

function allowLocalImageUrlTransform(url: string): string {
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

const MarkdownImage: React.FC<React.ImgHTMLAttributes<HTMLImageElement>> = ({
  src,
  alt,
  title,
  className,
  ...props
}) => {
  const imageId = extractImageIdFromUri(src);
  const [resolvedSrc, setResolvedSrc] = useState<string>(() => {
    if (!src) return '';
    if (imageId) return getCachedImageObjectUrl(imageId) || '';
    return src;
  });
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>(() => {
    if (!src) return 'missing';
    if (!imageId) return 'ready';
    return getCachedImageObjectUrl(imageId) ? 'ready' : 'loading';
  });

  useEffect(() => {
    let cancelled = false;
    if (!src) {
      setResolvedSrc('');
      setStatus('missing');
      return;
    }
    if (!imageId) {
      setResolvedSrc(src);
      setStatus('ready');
      return;
    }

    const cached = getCachedImageObjectUrl(imageId);
    if (cached) {
      setResolvedSrc(cached);
      setStatus('ready');
      return;
    }

    setStatus('loading');
    void resolveImageUrl(src)
      .then((url) => {
        if (cancelled) return;
        if (url) {
          setResolvedSrc(url);
          setStatus('ready');
        } else {
          setResolvedSrc('');
          setStatus('missing');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedSrc('');
          setStatus('missing');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [src, imageId]);

  if (status === 'loading') {
    return (
      <span className="inline-flex items-center gap-2 px-3 py-2 my-2 rounded-lg border border-zinc-800 bg-zinc-900/70 text-xs text-zinc-400">
        Loading image{alt ? `: ${alt}` : ''}...
      </span>
    );
  }

  if (status === 'missing' || !resolvedSrc) {
    return (
      <span className="inline-flex items-center gap-2 px-3 py-2 my-2 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-300">
        Missing local image{alt ? ` (${alt})` : ''}
      </span>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt || 'image'}
      title={title}
      loading="lazy"
      onError={() => setStatus('missing')}
      className={className || 'max-w-full rounded-lg border border-zinc-800/80 my-3 shadow-md'}
      {...props}
    />
  );
};

const MD_SHORTCUT_TO_CMD: [ShortcutActionId, RichMarkdownCommand][] = [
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
  ['md.image', 'image'],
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

interface EditorAreaProps {
  notes: Note[];
  filteredNotes: Note[];
  notebooks: string[];
  selectedNotebook: string | null;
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
  onEmptyInbox: () => Promise<number> | void;
  onEmptyTrash: () => Promise<number> | void;
  onTogglePin: (id: string) => void;
  onToggleTodoType: (id: string) => void;
  onToggleTodoCompleted: (id: string) => void;
  onToggleLock: (id: string) => void;
  onDuplicateNote: (id: string) => void;
  onExportMarkdown: (note: Note) => void;
  onExportHtml: (note: Note) => void;
  onSelectNoteByTitle: (title: string) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  isNoteListOpen: boolean;
  onToggleNoteList: () => void;
  onToggleSidebar: () => void;
  isInspectorOpen: boolean;
  onToggleInspector: () => void;
  onToggleTask: (noteId: string, lineIndex: number) => void;
  onOpenStatsModal: () => void;
  onOpenOptionsModal: () => void;
  onOpenSyncModal?: () => void;
  onOpenNoteProperties: () => void;
  onOpenHistoryDrawer: () => void;
  onFlushVersionSnapshot: (noteId: string) => void;
  driveBackupStatus?: DriveBackupStatus;
  editorMode: 'edit' | 'preview' | 'split';
  setEditorMode: (m: 'edit' | 'preview' | 'split') => void;
  isFindReplaceOpen: boolean;
  setIsFindReplaceOpen: React.Dispatch<React.SetStateAction<boolean>>;
  editorPrefs: EditorPreferences;
  onUpdateEditorPrefs: (next: EditorPreferences) => void;
  shortcuts: ShortcutMap;
  hotstrings: HotstringMap;
  customHotstrings: CustomHotstring[];
  onTriggerActionById: (id: ShortcutActionId) => void;
}

export const EditorArea: React.FC<EditorAreaProps> = ({
  notes,
  filteredNotes,
  notebooks,
  selectedNotebook,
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
  onEmptyInbox,
  onEmptyTrash,
  onTogglePin,
  onToggleTodoType,
  onToggleTodoCompleted,
  onToggleLock,
  onDuplicateNote,
  onExportMarkdown,
  onExportHtml,
  onSelectNoteByTitle,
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
  onOpenSyncModal,
  onOpenNoteProperties,
  onOpenHistoryDrawer,
  onFlushVersionSnapshot,
  driveBackupStatus,
  editorMode,
  setEditorMode,
  isFindReplaceOpen,
  setIsFindReplaceOpen,
  editorPrefs,
  onUpdateEditorPrefs,
  shortcuts,
  hotstrings,
  customHotstrings,
  onTriggerActionById,
}) => {
  const [newTagInput, setNewTagInput] = useState<string>('');
  const [isAddingTag, setIsAddingTag] = useState<boolean>(false);
  const [showNoteMenu, setShowNoteMenu] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');
  const [replaceQuery, setReplaceQuery] = useState<string>('');
  const [confirmEmptyTarget, setConfirmEmptyTarget] = useState<'inbox' | 'trash' | null>(null);
  const [isDraggingImage, setIsDraggingImage] = useState<boolean>(false);
  const editorViewRef = useRef<EditorView | null>(null);
  const shortcutsRef = useRef<ShortcutMap>(shortcuts);
  shortcutsRef.current = shortcuts;
  const hotstringsRef = useRef<HotstringMap>(hotstrings);
  hotstringsRef.current = hotstrings;
  const customHotstringsRef = useRef<CustomHotstring[]>(customHotstrings);
  customHotstringsRef.current = customHotstrings;
  const onTriggerActionRef = useRef(onTriggerActionById);
  onTriggerActionRef.current = onTriggerActionById;
  const activeNoteLockedRef = useRef<boolean>(Boolean(activeNote?.locked));
  activeNoteLockedRef.current = Boolean(activeNote?.locked);

  const insertImageFilesAtPosition = async (
    view: EditorView | null,
    files: File[],
    insertPos?: number
  ) => {
    if (!view || activeNoteLockedRef.current || files.length === 0) return;

    const sel = view.state.selection.main;
    const from = insertPos !== undefined ? insertPos : sel.from;
    const to = insertPos !== undefined ? insertPos : sel.to;

    const snippets: string[] = [];
    for (const file of files) {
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
    const safeFrom = Math.max(0, Math.min(from, view.state.doc.length));
    const safeTo = Math.max(safeFrom, Math.min(to, view.state.doc.length));

    view.dispatch({
      changes: { from: safeFrom, to: safeTo, insert: insertText },
      selection: { anchor: safeFrom + insertText.length },
    });
    view.focus();
  };

  const insertImageFilesRef = useRef(insertImageFilesAtPosition);
  insertImageFilesRef.current = insertImageFilesAtPosition;

  const activeWordStats = useMemo(() => {
    const text = activeNote?.content || '';
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    const charsNoSpaces = text.replace(/\s/g, '').length;
    const lines = text ? text.split('\n').length : 0;
    const readMin = words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));
    return { words, chars, charsNoSpaces, lines, readMin };
  }, [activeNote]);

  const vaultWordStats = useMemo(() => {
    const active = notes.filter(n => !n.trash);
    let words = 0;
    for (const n of active) {
      const t = n.content.trim();
      if (t) words += t.split(/\s+/).length;
    }
    return { notesCount: active.length, words };
  }, [notes]);

  const cmExtensions = useMemo(() => {
    const cmdLookup = new Map<ShortcutActionId, RichMarkdownCommand>(MD_SHORTCUT_TO_CMD);

    const exts = [
      markdown(),
      EditorView.domEventHandlers({
        keydown(e, view) {
          const map = shortcutsRef.current;
          for (const [actionId, cmd] of MD_SHORTCUT_TO_CMD) {
            if (matchesShortcut(e, map[actionId])) {
              e.preventDefault();
              applyRichMarkdownCommand(view, cmd);
              return true;
            }
          }
          return false;
        },
        paste(e, view) {
          if (activeNoteLockedRef.current) return false;
          const clipboard = e.clipboardData;
          if (!clipboard) return false;

          const pastedImages: File[] = [];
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

          if (pastedImages.length === 0) return false;
          e.preventDefault();
          void insertImageFilesRef.current(view, pastedImages);
          return true;
        },
        dragover(e) {
          if (activeNoteLockedRef.current) return false;
          const hasFiles = e.dataTransfer?.types?.includes('Files');
          if (!hasFiles) return false;
          e.preventDefault();
          return true;
        },
        drop(e, view) {
          if (activeNoteLockedRef.current) return false;
          const droppedFiles = Array.from(e.dataTransfer?.files || []).filter(f =>
            isSupportedImageFile(f.name, f.type)
          );
          if (droppedFiles.length === 0) return false;
          e.preventDefault();
          setIsDraggingImage(false);
          const dropPos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.from;
          void insertImageFilesRef.current(view, droppedFiles, dropPos);
          return true;
        },
      }),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return;
        const isTyping = update.transactions.some(tr => tr.isUserEvent('input.type'));
        if (!isTyping) return;

        const sel = update.state.selection.main;
        if (!sel.empty) return;

        const head = sel.head;
        const line = update.state.doc.lineAt(head);
        const before = line.text.slice(0, head - line.from);
        if (before.length < 2) return;

        // 1. Check built-in command hotstrings (Rich Markdown Tools, Note Options, Workspace)
        const actionCandidates = (Object.entries(hotstringsRef.current) as [ShortcutActionId, string][])
          .map(([id, raw]) => ({ id, trigger: (raw || '').trim() }))
          .filter(item => item.trigger.length >= 2 && before.endsWith(item.trigger))
          .sort((a, b) => b.trigger.length - a.trigger.length);

        if (actionCandidates.length > 0) {
          const { id, trigger } = actionCandidates[0];
          queueMicrotask(() => {
            const view = editorViewRef.current;
            if (!view) return;
            const curHead = view.state.selection.main.head;
            if (curHead < trigger.length) return;
            if (view.state.sliceDoc(curHead - trigger.length, curHead) !== trigger) return;

            view.dispatch({
              changes: { from: curHead - trigger.length, to: curHead, insert: '' },
              selection: { anchor: curHead - trigger.length },
            });

            const mdCmd = cmdLookup.get(id);
            if (mdCmd) {
              applyRichMarkdownCommand(view, mdCmd);
            } else {
              onTriggerActionRef.current(id);
            }
          });
          return;
        }

        // 2. Check custom text-expansion hotstrings (snippets)
        const snippetCandidates = customHotstringsRef.current
          .map(item => ({ ...item, trigger: item.trigger.trim() }))
          .filter(item => item.trigger.length >= 2 && before.endsWith(item.trigger))
          .sort((a, b) => b.trigger.length - a.trigger.length);

        if (snippetCandidates.length > 0) {
          const { trigger, replacement } = snippetCandidates[0];
          queueMicrotask(() => {
            const view = editorViewRef.current;
            if (!view) return;
            const curHead = view.state.selection.main.head;
            if (curHead < trigger.length) return;
            if (view.state.sliceDoc(curHead - trigger.length, curHead) !== trigger) return;

            view.dispatch({
              changes: { from: curHead - trigger.length, to: curHead, insert: replacement },
              selection: { anchor: curHead - trigger.length + replacement.length },
            });
            view.focus();
          });
        }
      }),
    ];
    if (editorPrefs.wordWrap) {
      exts.push(EditorView.lineWrapping);
    }
    return exts;
  }, [editorPrefs.wordWrap]);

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

  const handleReplaceOne = () => {
    if (!activeNote || !findQuery || activeNote.locked) return;
    const idx = activeNote.content.toLowerCase().indexOf(findQuery.toLowerCase());
    if (idx === -1) return;
    const next =
      activeNote.content.slice(0, idx) +
      replaceQuery +
      activeNote.content.slice(idx + findQuery.length);
    onUpdateNote(activeNote.id, { content: next });
  };

  const handleReplaceAll = () => {
    if (!activeNote || !findQuery || activeNote.locked) return;
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const next = activeNote.content.replace(new RegExp(escaped, 'gi'), replaceQuery);
    onUpdateNote(activeNote.id, { content: next });
  };

  const findMatchCount = useMemo(() => {
    if (!activeNote || !findQuery) return 0;
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (activeNote.content.match(new RegExp(escaped, 'gi')) || []).length;
  }, [activeNote, findQuery]);

  let checkboxRenderIdx = 0;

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
          <div className="fixed inset-y-0 left-0 z-30 md:static md:z-auto w-80 max-w-[85vw] border-r border-zinc-800 flex flex-col bg-zinc-900 md:bg-zinc-900/50 shrink-0 shadow-2xl md:shadow-none">
            <div className="px-3 pt-3 pb-2 border-b border-zinc-800/80 flex items-center justify-between gap-2">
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
                {selectedNotebook === 'Inbox' && viewFilter !== 'trash' && filteredNotes.length > 0 && (
                  confirmEmptyTarget === 'inbox' ? (
                    <div className="flex items-center gap-1 mr-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmEmptyTarget(null);
                          void onEmptyInbox();
                        }}
                        className="px-2 py-0.5 bg-amber-500/25 hover:bg-amber-500/40 border border-amber-500/40 text-amber-200 rounded text-[11px] font-medium transition"
                        title="Move all Inbox notes to Trash"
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
                      onClick={() => setConfirmEmptyTarget('inbox')}
                      className="px-2 py-1 mr-1 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 rounded text-[11px] font-medium flex items-center gap-1 transition"
                      title="Empty Inbox (move all Inbox notes to Trash)"
                    >
                      <Trash2 size={11} /> Empty Inbox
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

            {/* Joplin Sort Controls */}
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
              <button
                onClick={onOpenOptionsModal}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-cyan-400"
                title={`Joplin Options & Shortcuts (${shortcuts['app.openOptions'] || 'Ctrl+,'})`}
              >
                <Sliders size={12} />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40">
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
              filteredNotes.map(note => {
                const isActive = activeNote?.id === note.id;
                return (
                  <div
                    key={note.id}
                    onClick={() => openNoteTab(note.id)}
                    className={`p-3 cursor-pointer transition group hover:bg-zinc-800/50 ${
                      isActive ? 'bg-cyan-600/10 border-l-2 border-cyan-500' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1 gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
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
                              : isActive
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
                      {note.content || 'No additional text'}
                    </p>
                    <div className="flex items-center justify-between text-[10px] text-zinc-500 gap-2">
                      <span className="bg-zinc-800 px-1.5 py-0.5 rounded text-zinc-400 truncate max-w-[130px]">
                        {note.notebook}
                      </span>
                      <span className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span>{note.content.trim() ? note.content.trim().split(/\s+/).length : 0}w</span>
                        <span className="flex items-center gap-1">
                          <Clock size={10} /> {new Date(note.updatedAt).toLocaleDateString()}
                        </span>
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          </div>
        </>
      )}

      {/* Editor & Preview Pane */}
      <div className="flex-1 min-w-0 flex flex-col h-full bg-zinc-950 overflow-hidden">
        {/* Tabs Bar */}
        <div className="h-10 bg-zinc-900 border-b border-zinc-800 flex items-center overflow-x-auto px-2 gap-1 shrink-0">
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
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {openTabs.length === 0 && <div className="text-xs text-zinc-500 px-2">No open tabs</div>}
        </div>

        {/* Toolbar & Joplin Metadata Bar */}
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
                  value={activeNote.title}
                  disabled={Boolean(activeNote.locked)}
                  onChange={e => onUpdateNote(activeNote.id, { title: e.target.value })}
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
                    className={`px-2 py-1 rounded-md flex items-center gap-1 transition ${
                      editorMode === 'edit' ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                    title="Editor Only"
                  >
                    <Edit3 size={13} /> Edit
                  </button>
                  <button
                    onClick={() => setEditorMode('split')}
                    className={`px-2 py-1 rounded-md flex items-center gap-1 transition ${
                      editorMode === 'split' ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                    title={`Split View (${shortcuts['app.cycleLayout'] || 'Ctrl+L'})`}
                  >
                    <Columns size={13} /> Split
                  </button>
                  <button
                    onClick={() => setEditorMode('preview')}
                    className={`px-2 py-1 rounded-md flex items-center gap-1 transition ${
                      editorMode === 'preview' ? 'bg-cyan-600 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                    title="Preview Only"
                  >
                    <Eye size={13} /> Preview
                  </button>
                </div>

                {/* Joplin Note Options Dropdown */}
                <button
                  onClick={() => setShowNoteMenu(prev => !prev)}
                  className="p-1.5 rounded-lg border border-zinc-700/60 bg-zinc-900 text-zinc-400 hover:text-white transition"
                  title="More Joplin Note Options"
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

            {/* Notebook Assignment, Tags & Due Date Row */}
            <div className="flex items-center flex-wrap gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 bg-zinc-900 border border-zinc-800 rounded-md px-2 py-1">
                <Folder size={12} className="text-cyan-400" />
                <select
                  value={activeNote.notebook}
                  onChange={e => onUpdateNote(activeNote.id, { notebook: e.target.value })}
                  className="bg-transparent text-zinc-300 focus:outline-none cursor-pointer"
                  title="Move note to notebook"
                >
                  {notebooks.map(nb => (
                    <option key={nb} value={nb} className="bg-zinc-900 text-zinc-200">
                      {nb}
                    </option>
                  ))}
                </select>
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

        {/* Joplin Rich Markdown Toolbar */}
        {activeNote && editorPrefs.showRichToolbar && (editorMode === 'edit' || editorMode === 'split') && (
          <RichMarkdownToolbar
            shortcuts={shortcuts}
            hotstrings={hotstrings}
            disabled={Boolean(activeNote.locked)}
            onCommand={(cmd, opts) => applyRichMarkdownCommand(editorViewRef.current, cmd, opts)}
            onOpenShortcutsModal={onOpenOptionsModal}
            showFindReplace={isFindReplaceOpen}
            onToggleFindReplace={() => setIsFindReplaceOpen(prev => !prev)}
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

        {/* Editor Content Area */}
        <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
          {activeNote ? (
            <>
              {(editorMode === 'edit' || editorMode === 'split') && (
                <div
                  className={`overflow-y-auto relative transition ${
                    editorMode === 'split'
                      ? 'w-full h-1/2 md:h-full md:w-1/2 border-b md:border-b-0 md:border-r border-zinc-800'
                      : 'w-full h-full'
                  } ${isDraggingImage ? 'ring-2 ring-inset ring-cyan-500/70 bg-cyan-500/5' : ''}`}
                  style={{ fontSize: `${editorPrefs.fontSize}px` }}
                  spellCheck={editorPrefs.spellCheck}
                  onDragOver={e => {
                    if (activeNote.locked) return;
                    if (e.dataTransfer?.types?.includes('Files')) {
                      e.preventDefault();
                      if (!isDraggingImage) setIsDraggingImage(true);
                    }
                  }}
                  onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setIsDraggingImage(false);
                    }
                  }}
                  onDrop={e => {
                    setIsDraggingImage(false);
                    if (e.defaultPrevented || activeNote.locked) return;
                    const droppedFiles = Array.from(e.dataTransfer?.files || []).filter(f =>
                      isSupportedImageFile(f.name, f.type)
                    );
                    if (droppedFiles.length === 0) return;
                    e.preventDefault();
                    const view = editorViewRef.current;
                    const dropPos =
                      view?.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view?.state.selection.main.from;
                    void insertImageFilesAtPosition(view, droppedFiles, dropPos ?? undefined);
                  }}
                >
                  <CodeMirror
                    value={activeNote.content}
                    height="100%"
                    theme="dark"
                    editable={!activeNote.locked}
                    basicSetup={{ lineNumbers: editorPrefs.lineNumbers }}
                    extensions={cmExtensions}
                    onCreateEditor={view => {
                      editorViewRef.current = view;
                    }}
                    onChange={val => onUpdateNote(activeNote.id, { content: val })}
                    className="h-full font-mono"
                  />
                </div>
              )}

              {(editorMode === 'preview' || editorMode === 'split') && (
                <div
                  className={`overflow-y-auto p-4 sm:p-6 prose prose-invert max-w-none bg-zinc-950 ${
                    editorMode === 'split' ? 'w-full h-1/2 md:h-full md:w-1/2' : 'w-full h-full'
                  }`}
                >
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm, remarkJoplinExtensions]}
                    urlTransform={allowLocalImageUrlTransform}
                    components={{
                      img: MarkdownImage,
                      a: ({ href, children, ...props }) => {
                        if (href?.startsWith('#wikilink:')) {
                          const targetTitle = decodeURIComponent(href.slice('#wikilink:'.length));
                          return (
                            <button
                              type="button"
                              onClick={() => onSelectNoteByTitle(targetTitle)}
                              className="text-cyan-400 underline decoration-cyan-500/50 hover:text-cyan-300 font-medium"
                            >
                              {children}
                            </button>
                          );
                        }
                        return (
                          <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                            {children}
                          </a>
                        );
                      },
                      input: ({ node, ...props }) => {
                        if (props.type === 'checkbox') {
                          const currentTaskIdx = checkboxRenderIdx++;
                          return (
                            <input
                              type="checkbox"
                              checked={Boolean(props.checked)}
                              onChange={() => {
                                const lines = activeNote.content.split('\n');
                                let seen = 0;
                                for (let i = 0; i < lines.length; i++) {
                                  const t = lines[i].trim();
                                  if (t.startsWith('- [ ]') || t.startsWith('- [x]')) {
                                    if (seen === currentTaskIdx) {
                                      onToggleTask(activeNote.id, i);
                                      break;
                                    }
                                    seen++;
                                  }
                                }
                              }}
                              className="cursor-pointer accent-cyan-500 mr-2"
                            />
                          );
                        }
                        return <input {...props} />;
                      },
                    }}
                  >
                    {activeNote.content}
                  </ReactMarkdown>
                </div>
              )}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-zinc-500 gap-3">
              <p>No note selected</p>
              <button onClick={() => onCreateNote(false)} className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs px-4 py-2 rounded-lg">
                Create Note
              </button>
            </div>
          )}
        </div>

        {/* Bottom Obsidian/Joplin Word & Vault Status Bar */}
        <div className="h-7 px-3 bg-zinc-900/90 border-t border-zinc-800 flex items-center justify-between text-[11px] text-zinc-400 shrink-0 select-none tabular-nums">
          <div className="flex items-center gap-3 truncate">
            {activeNote ? (
              <>
                <span className="text-zinc-200 font-medium">{activeWordStats.words.toLocaleString()} words</span>
                <span aria-hidden="true" className="text-zinc-600">·</span>
                <span>{activeWordStats.chars.toLocaleString()} chars ({activeWordStats.charsNoSpaces.toLocaleString()} no spaces)</span>
                <span aria-hidden="true" className="text-zinc-600">·</span>
                <span>{activeWordStats.lines.toLocaleString()} lines</span>
                <span aria-hidden="true" className="text-zinc-600">·</span>
                <span>~{activeWordStats.readMin} min read</span>
              </>
            ) : (
              <span>No note selected</span>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {driveBackupStatus && (
              <button
                type="button"
                onClick={onOpenSyncModal}
                className="flex items-center gap-1.5 text-zinc-400 hover:text-zinc-200 transition"
                title="Google Drive Backup Settings (NoteNotes_Backup)"
              >
                {driveBackupStatus.state === 'backing-up' ? (
                  <RefreshCw size={11} className="animate-spin text-cyan-400" />
                ) : (
                  <Cloud
                    size={11}
                    className={
                      driveBackupStatus.state === 'up-to-date'
                        ? 'text-emerald-400'
                        : driveBackupStatus.state === 'pending'
                        ? 'text-amber-400'
                        : driveBackupStatus.state === 'error'
                        ? 'text-red-400'
                        : 'text-zinc-500'
                    }
                  />
                )}
                <span className="hidden sm:inline">{driveBackupStatus.label}</span>
              </button>
            )}
            <button
              onClick={onOpenStatsModal}
              className="flex items-center gap-1.5 text-zinc-400 hover:text-cyan-400 transition shrink-0"
              title={`Open Vault Statistics (${shortcuts['app.vaultStats'] || 'Alt+S'})`}
            >
              <BarChart3 size={12} className="text-cyan-400" />
              <span>Vault: {vaultWordStats.notesCount} notes · {vaultWordStats.words.toLocaleString()} words</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
