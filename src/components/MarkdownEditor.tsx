import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import {
  CustomHotstring,
  EditorPreferences,
  HotstringMap,
  ShortcutActionId,
  ShortcutMap,
} from '../types/note';
import { applyRichMarkdownCommand, RichMarkdownCommand } from '../services/markdownTools';
import { matchesShortcut, resolveDynamicHotstringReplacement } from '../services/shortcuts';
import { liveMarkdownExtension } from '../services/editor/liveMarkdownExtension';
import { filterSlashCommands, SlashCommandItem } from '../services/editor/slashCommands';
import {
  buildNoteImageUri,
  isSupportedImageFile,
  saveImageBlob,
  SUPPORTED_IMAGE_ACCEPT,
} from '../services/storage/imageStore';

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

function isLineInsideFence(view: EditorView, lineNumber: number): boolean {
  let inFence = false;
  for (let ln = 1; ln < lineNumber; ln++) {
    const trimmed = view.state.doc.line(ln).text.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
    }
  }
  return inFence;
}

function handleSmartListEnter(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;

  const line = view.state.doc.lineAt(sel.head);
  if (isLineInsideFence(view, line.number)) return false;

  const text = line.text;
  const cursorCol = sel.head - line.from;

  // 1. Task checkbox (- [ ] item or * [x] item)
  const taskMatch = text.match(/^(\s*)([-*+])\s+\[([ xX])\](?:\s+(.*))?$/);
  if (taskMatch) {
    const indent = taskMatch[1];
    const marker = taskMatch[2];
    const body = taskMatch[4] ?? '';
    const prefixMatch = text.match(/^(\s*[-*+]\s+\[[ xX]\]\s*)/);
    const prefixLen = prefixMatch ? prefixMatch[1].length : text.length;
    if (cursorCol < prefixLen && body.trim().length > 0) return false;

    if (body.trim() === '') {
      // Exit list cleanly
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
      });
      return true;
    }

    const nextInsert = `\n${indent}${marker} [ ] `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: nextInsert },
      selection: { anchor: sel.head + nextInsert.length },
    });
    return true;
  }

  // 2. Unordered bullet (- item, * item, + item)
  const bulletMatch = text.match(/^(\s*)([-*+])(\s+)(.*)$/);
  if (bulletMatch) {
    const indent = bulletMatch[1];
    const marker = bulletMatch[2];
    const prefixLen = indent.length + marker.length + bulletMatch[3].length;
    const body = bulletMatch[4];
    if (cursorCol < prefixLen && body.trim().length > 0) return false;

    if (body.trim() === '') {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
      });
      return true;
    }

    const nextInsert = `\n${indent}${marker} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: nextInsert },
      selection: { anchor: sel.head + nextInsert.length },
    });
    return true;
  }

  // 3. Ordered list (1. item, 2) item)
  const orderedMatch = text.match(/^(\s*)(\d+)([.)])(\s+)(.*)$/);
  if (orderedMatch) {
    const indent = orderedMatch[1];
    const num = parseInt(orderedMatch[2], 10);
    const punct = orderedMatch[3];
    const prefixLen = indent.length + orderedMatch[2].length + punct.length + orderedMatch[4].length;
    const body = orderedMatch[5];
    if (cursorCol < prefixLen && body.trim().length > 0) return false;

    if (body.trim() === '') {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
      });
      return true;
    }

    const nextInsert = `\n${indent}${num + 1}${punct} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: nextInsert },
      selection: { anchor: sel.head + nextInsert.length },
    });
    return true;
  }

  return false;
}

function handleSmartTabIndent(view: EditorView, isShift: boolean): boolean {
  const sel = view.state.selection.main;
  const doc = view.state.doc;
  const startLine = doc.lineAt(sel.from).number;
  const endLine = doc.lineAt(sel.to).number;

  const changes: { from: number; to: number; insert: string }[] = [];
  let anchorDelta = 0;
  let headDelta = 0;

  for (let ln = startLine; ln <= endLine; ln++) {
    const line = doc.line(ln);
    if (isShift) {
      const m = line.text.match(/^(\t| {1,2})/);
      if (m) {
        const removeLen = m[0].length;
        changes.push({ from: line.from, to: line.from + removeLen, insert: '' });
        if (ln === startLine) {
          anchorDelta -= Math.min(removeLen, Math.max(0, sel.from - line.from));
        }
        headDelta -= ln === endLine ? Math.min(removeLen, Math.max(0, sel.to - line.from)) : removeLen;
      }
    } else {
      changes.push({ from: line.from, to: line.from, insert: '  ' });
      if (ln === startLine) anchorDelta += 2;
      headDelta += 2;
    }
  }

  if (changes.length === 0) return true;

  const nextAnchor = Math.max(0, sel.anchor + (sel.anchor <= sel.head ? anchorDelta : headDelta));
  const nextHead = Math.max(0, sel.head + (sel.anchor <= sel.head ? headDelta : anchorDelta));

  view.dispatch({
    changes,
    selection: { anchor: nextAnchor, head: nextHead },
  });
  return true;
}

export interface MarkdownEditorProps {
  noteId: string;
  value: string;
  locked: boolean;
  editorPrefs: EditorPreferences;
  shortcuts: ShortcutMap;
  hotstrings: HotstringMap;
  customHotstrings: CustomHotstring[];
  jumpToHeadingRequest?: { text: string; lineIndex: number; nonce: number } | null;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  onChange: (nextContent: string) => void;
  onTriggerActionById: (id: ShortcutActionId) => void;
}

export const MarkdownEditor: React.FC<MarkdownEditorProps> = ({
  noteId,
  value,
  locked,
  editorPrefs,
  shortcuts,
  hotstrings,
  customHotstrings,
  jumpToHeadingRequest,
  editorViewRef,
  onChange,
  onTriggerActionById,
}) => {
  const [isDraggingImage, setIsDraggingImage] = useState<boolean>(false);
  const [slashMenu, setSlashMenu] = useState<{
    query: string;
    from: number;
    to: number;
    top: number;
    left: number;
    selectedIndex: number;
  } | null>(null);

  // Uncontrolled draft buffer: zero React re-renders or vault round-trips while typing
  const draftRef = useRef<string>(value);
  const lastFlushedRef = useRef<string>(value);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteIdRef = useRef<string>(noteId);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const flushChanges = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const currentDraft = draftRef.current;
    if (currentDraft !== lastFlushedRef.current) {
      lastFlushedRef.current = currentDraft;
      onChangeRef.current(currentDraft);
    }
  }, []);
  const flushChangesRef = useRef(flushChanges);
  flushChangesRef.current = flushChanges;

  // Flush pending changes before switching notes
  useEffect(() => {
    if (noteIdRef.current !== noteId) {
      if (draftRef.current !== lastFlushedRef.current) {
        onChangeRef.current(draftRef.current);
      }
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      noteIdRef.current = noteId;
      draftRef.current = value;
      lastFlushedRef.current = value;
    }
  }, [noteId, value]);

  // Flush pending changes on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      if (draftRef.current !== lastFlushedRef.current) {
        onChangeRef.current(draftRef.current);
      }
    };
  }, []);

  // Flush immediately on window blur or explicit profile-switch flush event
  useEffect(() => {
    const onWindowBlur = () => {
      flushChangesRef.current();
    };
    const onFlushEditor = () => {
      flushChangesRef.current();
    };
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('notenotes:flush-editor', onFlushEditor);
    return () => {
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('notenotes:flush-editor', onFlushEditor);
    };
  }, []);

  // Sync external changes (e.g. undo, search replace-all, cloud sync) when idle
  useEffect(() => {
    if (noteIdRef.current === noteId && !debounceTimerRef.current && value !== draftRef.current) {
      draftRef.current = value;
      lastFlushedRef.current = value;
      const view = editorViewRef.current;
      if (view && view.state.doc.toString() !== value) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: value },
        });
      }
    }
  }, [value, noteId, editorViewRef]);

  const handleCmChange = useCallback(
    (nextVal: string) => {
      draftRef.current = nextVal;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        flushChanges();
      }, 1000);
    },
    [flushChanges]
  );

  const slashImageInputRef = useRef<HTMLInputElement | null>(null);
  const slashMenuRef = useRef(slashMenu);
  slashMenuRef.current = slashMenu;
  const shortcutsRef = useRef<ShortcutMap>(shortcuts);
  shortcutsRef.current = shortcuts;
  const hotstringsRef = useRef<HotstringMap>(hotstrings);
  hotstringsRef.current = hotstrings;
  const customHotstringsRef = useRef<CustomHotstring[]>(customHotstrings);
  customHotstringsRef.current = customHotstrings;
  const onTriggerActionRef = useRef(onTriggerActionById);
  onTriggerActionRef.current = onTriggerActionById;
  const lockedRef = useRef<boolean>(locked);
  lockedRef.current = locked;

  const slashItems = useMemo(
    () => (slashMenu ? filterSlashCommands(slashMenu.query) : []),
    [slashMenu]
  );
  const slashItemsRef = useRef<SlashCommandItem[]>(slashItems);
  slashItemsRef.current = slashItems;

  const executeSlashItem = (item: SlashCommandItem) => {
    const view = editorViewRef.current;
    const menu = slashMenuRef.current;
    if (!view || !menu) return;
    setSlashMenu(null);

    const safeFrom = Math.max(0, Math.min(menu.from, view.state.doc.length));
    const safeTo = Math.max(safeFrom, Math.min(menu.to, view.state.doc.length));
    view.dispatch({
      changes: { from: safeFrom, to: safeTo, insert: '' },
      selection: { anchor: safeFrom },
    });

    if (item.command === 'image') {
      slashImageInputRef.current?.click();
      return;
    }

    if (item.command === 'table') {
      applyRichMarkdownCommand(view, 'table', { rows: 3, cols: 3 });
      return;
    }

    applyRichMarkdownCommand(view, item.command);
  };
  const executeSlashItemRef = useRef(executeSlashItem);
  executeSlashItemRef.current = executeSlashItem;

  useEffect(() => {
    setSlashMenu(null);
  }, [noteId]);

  useEffect(() => {
    if (!jumpToHeadingRequest || !editorViewRef.current) return;
    const view = editorViewRef.current;
    const lineNum = Math.min(view.state.doc.lines, Math.max(1, jumpToHeadingRequest.lineIndex + 1));
    const line = view.state.doc.line(lineNum);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 24 }),
    });
    view.focus();
  }, [jumpToHeadingRequest, editorViewRef]);

  const insertImageFilesAtPosition = async (
    view: EditorView | null,
    files: File[],
    insertPos?: number
  ) => {
    if (!view || lockedRef.current || files.length === 0) return;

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

  const cmExtensions = useMemo(() => {
    const cmdLookup = new Map<ShortcutActionId, RichMarkdownCommand>(MD_SHORTCUT_TO_CMD);

    const exts = [
      markdown(),
      liveMarkdownExtension,
      EditorView.contentAttributes.of({
        spellcheck: editorPrefs.spellCheck !== false ? 'true' : 'false',
        autocorrect: 'on',
      }),
      Prec.highest(
        EditorView.domEventHandlers({
          blur() {
            flushChangesRef.current();
            return false;
          },
          keydown(e, view) {
            // Immediate Ctrl+S / Cmd+S save flush
            if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
              e.preventDefault();
              flushChangesRef.current();
              return true;
            }

            // Allow interactive embedded widgets (e.g. table cells) to handle their own keys
            const targetEl = e.target as HTMLElement | null;
            if (targetEl?.closest('.cm-nn-table-widget')) {
              return false;
            }

            // 1. Slash command popup navigation takes priority when open
            const menu = slashMenuRef.current;
            const items = slashItemsRef.current;
            if (menu) {
              if (e.key === 'Escape') {
                e.preventDefault();
                setSlashMenu(null);
                return true;
              }
              if (items.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashMenu(prev =>
                    prev ? { ...prev, selectedIndex: (prev.selectedIndex + 1) % items.length } : null
                  );
                  return true;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashMenu(prev =>
                    prev
                      ? { ...prev, selectedIndex: (prev.selectedIndex - 1 + items.length) % items.length }
                      : null
                  );
                  return true;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  const chosen = items[Math.min(menu.selectedIndex, items.length - 1)];
                  if (chosen) executeSlashItemRef.current(chosen);
                  return true;
                }
              }
            }

            // 2. Joplin & custom Markdown keyboard shortcuts
            const map = shortcutsRef.current;
            for (const [actionId, cmd] of MD_SHORTCUT_TO_CMD) {
              if (matchesShortcut(e, map[actionId])) {
                e.preventDefault();
                e.stopPropagation();
                if (!lockedRef.current) {
                  applyRichMarkdownCommand(view, cmd, cmd === 'table' ? { rows: 3, cols: 3 } : undefined);
                }
                return true;
              }
            }

            if (!lockedRef.current) {
              // 3. Smart Enter list continuation / exit empty list item
              if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (handleSmartListEnter(view)) {
                  e.preventDefault();
                  e.stopPropagation();
                  return true;
                }
              }

              // 4. Tab / Shift+Tab nested sub-bullet & line indentation
              if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (handleSmartTabIndent(view, e.shiftKey)) {
                  e.preventDefault();
                  e.stopPropagation();
                  return true;
                }
              }
            }

            return false;
          },
          paste(e, view) {
            if (lockedRef.current) return false;
            const targetEl = e.target as HTMLElement | null;
            if (targetEl?.closest('.cm-nn-table-widget')) return false;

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
            if (lockedRef.current) return false;
            const hasFiles = e.dataTransfer?.types?.includes('Files');
            if (!hasFiles) return false;
            e.preventDefault();
            return true;
          },
          drop(e, view) {
            if (lockedRef.current) return false;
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
        })
      ),
      EditorView.updateListener.of(update => {
        if (update.docChanged || update.selectionSet) {
          const sel = update.state.selection.main;
          if (!lockedRef.current && sel.empty) {
            const head = sel.head;
            const line = update.state.doc.lineAt(head);
            const before = line.text.slice(0, head - line.from);
            const slashMatch = before.match(/(?:^|\s)(\/[a-zA-Z0-9_-]*)$/);
            if (slashMatch) {
              const token = slashMatch[1];
              const query = token.slice(1);
              const from = head - token.length;
              const coords = update.view.coordsAtPos(head);
              if (coords) {
                const winW = typeof window !== 'undefined' ? window.innerWidth : 1024;
                const winH = typeof window !== 'undefined' ? window.innerHeight : 768;
                const clampedLeft = Math.max(12, Math.min(coords.left, winW - 280));
                const clampedTop = Math.max(12, Math.min(coords.bottom + 6, winH - 290));
                setSlashMenu(prev => ({
                  query,
                  from,
                  to: head,
                  top: clampedTop,
                  left: clampedLeft,
                  selectedIndex: prev && prev.query === query ? prev.selectedIndex : 0,
                }));
              }
            } else if (slashMenuRef.current) {
              setSlashMenu(null);
            }
          } else if (slashMenuRef.current) {
            setSlashMenu(null);
          }
        }

        if (!update.docChanged) return;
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

        // 1. Built-in command hotstrings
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
              applyRichMarkdownCommand(view, mdCmd, mdCmd === 'table' ? { rows: 3, cols: 3 } : undefined);
            } else {
              onTriggerActionRef.current(id);
            }
          });
          return;
        }

        // 2. Custom text-expansion hotstrings
        const snippetCandidates = customHotstringsRef.current
          .map(item => ({ ...item, trigger: item.trigger.trim() }))
          .filter(item => item.trigger.length >= 2 && before.endsWith(item.trigger))
          .sort((a, b) => b.trigger.length - a.trigger.length);

        if (snippetCandidates.length > 0) {
          const { trigger, replacement } = snippetCandidates[0];
          const resolvedReplacement = resolveDynamicHotstringReplacement(replacement);
          queueMicrotask(() => {
            const view = editorViewRef.current;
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
        }
      }),
    ];

    if (editorPrefs.wordWrap) {
      exts.push(EditorView.lineWrapping);
    }
    return exts;
  }, [editorPrefs.wordWrap, editorViewRef]);

  return (
    <div
      className={`w-full h-full overflow-y-auto relative transition ${
        editorPrefs.editorFont === 'mono' ? 'nn-editor-font-mono' : 'nn-editor-font-sans'
      } ${
        editorPrefs.editorWidth === 'full' ? 'nn-editor-full' : 'nn-editor-centered'
      } ${isDraggingImage ? 'ring-2 ring-inset ring-cyan-500/70 bg-cyan-500/5' : ''}`}
      style={{ fontSize: `${editorPrefs.fontSize}px` }}
      spellCheck={editorPrefs.spellCheck}
      onDragOver={e => {
        if (locked) return;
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
        if (e.defaultPrevented || locked) return;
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
      {/* Hidden image picker for /image slash command */}
      <input
        ref={slashImageInputRef}
        type="file"
        multiple
        accept={SUPPORTED_IMAGE_ACCEPT}
        onChange={e => {
          const picked = Array.from(e.target.files || []).filter(f => isSupportedImageFile(f.name, f.type));
          e.target.value = '';
          if (picked.length > 0) {
            void insertImageFilesAtPosition(editorViewRef.current, picked);
          }
        }}
        className="hidden"
      />

      <CodeMirror
        key={noteId}
        value={value}
        height="100%"
        theme={editorPrefs.theme === 'light' ? 'light' : 'dark'}
        editable={!locked}
        basicSetup={{ lineNumbers: editorPrefs.lineNumbers }}
        extensions={cmExtensions}
        onCreateEditor={view => {
          editorViewRef.current = view;
        }}
        onChange={handleCmChange}
        className="h-full"
      />

      {/* Slash Command Floating Palette */}
      {slashMenu && slashItems.length > 0 && (
        <div
          style={{ top: `${slashMenu.top}px`, left: `${slashMenu.left}px` }}
          className="fixed z-50 w-64 max-h-64 overflow-y-auto bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl p-1.5 space-y-0.5 text-xs"
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 flex items-center justify-between">
            <span>Insert Block</span>
            <span className="font-mono text-zinc-500">↑↓ Enter</span>
          </div>
          {slashItems.map((item, idx) => {
            const selected = idx === Math.min(slashMenu.selectedIndex, slashItems.length - 1);
            return (
              <button
                key={item.id}
                type="button"
                onMouseDown={e => {
                  e.preventDefault();
                  executeSlashItem(item);
                }}
                onMouseEnter={() =>
                  setSlashMenu(prev => (prev ? { ...prev, selectedIndex: idx } : null))
                }
                className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition ${
                  selected ? 'bg-cyan-600/20 text-white' : 'text-zinc-300 hover:bg-zinc-800/80'
                }`}
              >
                <span className="w-7 h-6 rounded bg-zinc-800 border border-zinc-700/80 text-cyan-400 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                  {item.badge}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{item.label}</div>
                  <div className="text-[10px] text-zinc-400 truncate">{item.description}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
