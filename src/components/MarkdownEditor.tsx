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
import {
  flushActiveTableWidgets,
  liveMarkdownExtension,
} from '../services/editor/liveMarkdownExtension';
import {
  handleSmartListEnter,
  handleSmartTabIndent,
} from '../services/editor/markdownKeymapHelpers';
import { filterSlashCommands, SlashCommandItem } from '../services/editor/slashCommands';
import {
  buildNoteImageUri,
  isSupportedImageFile,
  saveImageBlob,
  SUPPORTED_IMAGE_ACCEPT,
} from '../services/storage/imageStore';
import { ImageLightboxModal, LightboxImageInfo } from './ImageLightboxModal';
import { convertClipboardToMarkdown } from '../utils/htmlToMarkdown';
import { pluginManager, usePluginRuntime } from '../services/plugins/pluginManager';
import { markEditorActivity } from '../services/performanceMode';
import { isLightTheme } from '../services/themes';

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

export const MarkdownEditor: React.FC<MarkdownEditorProps> = React.memo(({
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
  const pluginRuntime = usePluginRuntime();
  const [isDraggingImage, setIsDraggingImage] = useState<boolean>(false);
  const [lightboxImage, setLightboxImage] = useState<LightboxImageInfo | null>(null);
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const [slashMenu, setSlashMenu] = useState<{
    query: string;
    from: number;
    to: number;
    top: number;
    left: number;
    selectedIndex: number;
  } | null>(null);

  // Uncontrolled draft buffer: zero React re-renders or vault round-trips while typing
  const [cmInitialValue, setCmInitialValue] = useState<string>(value);
  const draftRef = useRef<string>(value);
  const lastFlushedRef = useRef<string>(value);
  const latestPropValueRef = useRef<string>(value);
  latestPropValueRef.current = value;
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteIdRef = useRef<string>(noteId);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const plainPasteRequestedAtRef = useRef<number>(0);

  const isEditorOrTableFocused = useCallback((view: EditorView | null): boolean => {
    if (typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('.cm-nn-table-widget')) return true;
      if (view && active && view.dom.contains(active)) return true;
    }
    return Boolean(view?.hasFocus);
  }, []);

  const flushChanges = useCallback(() => {
    const view = editorViewRef.current;
    if (view) {
      flushActiveTableWidgets(view.dom);
    }
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const currentDraft = draftRef.current;
    if (currentDraft !== lastFlushedRef.current) {
      lastFlushedRef.current = currentDraft;
      onChangeRef.current(currentDraft);
    }
  }, [editorViewRef]);
  const flushChangesRef = useRef(flushChanges);
  flushChangesRef.current = flushChanges;

  // Flush pending changes before switching notes
  useEffect(() => {
    if (noteIdRef.current !== noteId) {
      const prevView = editorViewRef.current;
      if (prevView) {
        flushActiveTableWidgets(prevView.dom);
      }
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
      setCmInitialValue(value);
    }
  }, [noteId, value, editorViewRef]);

  // Flush pending changes on unmount
  useEffect(() => {
    return () => {
      flushChangesRef.current();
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

  useEffect(() => {
    const container = editorContainerRef.current;
    if (!container) return;
    const handleOpenLightbox = (event: Event) => {
      const detail = (event as CustomEvent<LightboxImageInfo>).detail;
      if (detail?.src) {
        setLightboxImage(detail);
      }
    };
    container.addEventListener('notenotes:open-image-lightbox', handleOpenLightbox);
    return () => {
      container.removeEventListener('notenotes:open-image-lightbox', handleOpenLightbox);
    };
  }, []);

  // Sync external changes (e.g. undo, search replace-all, cloud sync) ONLY when idle and unfocused
  useEffect(() => {
    if (noteIdRef.current !== noteId || debounceTimerRef.current || value === draftRef.current) {
      return;
    }
    const view = editorViewRef.current;
    if (view && isEditorOrTableFocused(view)) {
      return;
    }
    draftRef.current = value;
    lastFlushedRef.current = value;
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
      });
    }
  }, [value, noteId, editorViewRef, isEditorOrTableFocused]);

  const handleCmChange = useCallback(
    (nextVal: string) => {
      draftRef.current = nextVal;
      markEditorActivity();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        flushChanges();
      }, 400);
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
    () => (slashMenu ? filterSlashCommands(slashMenu.query, pluginRuntime.slashCommands) : []),
    [slashMenu, pluginRuntime.slashCommands]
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

    if (item.pluginSlashKey) {
      if (!lockedRef.current) {
        const res = pluginManager.executeSlashCommand(item.pluginSlashKey);
        if (res.ok && typeof res.text === 'string') {
          view.dispatch({
            changes: { from: safeFrom, to: safeFrom, insert: res.text },
            selection: { anchor: safeFrom + res.text.length },
          });
          view.focus();
        }
      }
      return;
    }

    if (!item.command) return;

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
          blur(_e, view) {
            // Do not force external-sync overwrite if user merely clicked into an embedded table cell
            if (!isEditorOrTableFocused(view)) {
              flushChangesRef.current();
              if (
                !debounceTimerRef.current &&
                draftRef.current === lastFlushedRef.current &&
                latestPropValueRef.current !== draftRef.current &&
                view.state.doc.toString() !== latestPropValueRef.current
              ) {
                const nextExternal = latestPropValueRef.current;
                draftRef.current = nextExternal;
                lastFlushedRef.current = nextExternal;
                view.dispatch({
                  changes: { from: 0, to: view.state.doc.length, insert: nextExternal },
                });
              }
            }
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

            if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v') {
              plainPasteRequestedAtRef.current = Date.now();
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

            // Excel / Sheets often attach a fallback preview PNG alongside an HTML <table>;
            // prefer Markdown table conversion when tabular HTML is present.
            const hasHtmlTable = /<table\b/i.test(html);
            if (pastedImages.length > 0 && !hasHtmlTable) {
              e.preventDefault();
              void insertImageFilesRef.current(view, pastedImages);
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
        const insideTable =
          typeof document !== 'undefined' &&
          Boolean((document.activeElement as HTMLElement | null)?.closest('.cm-nn-table-widget'));

        if (update.docChanged || update.selectionSet) {
          const sel = update.state.selection.main;
          if (!insideTable && !lockedRef.current && sel.empty) {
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

        if (!update.docChanged || insideTable) return;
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
  }, [editorPrefs.wordWrap, editorViewRef, isEditorOrTableFocused]);

  const cmBasicSetup = useMemo(
    () => ({ lineNumbers: editorPrefs.lineNumbers }),
    [editorPrefs.lineNumbers]
  );

  return (
    <div
      ref={editorContainerRef}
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
        value={cmInitialValue}
        height="100%"
        theme={isLightTheme(editorPrefs.theme) ? 'light' : 'dark'}
        editable={!locked}
        basicSetup={cmBasicSetup}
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

      <ImageLightboxModal
        image={lightboxImage}
        onClose={() => setLightboxImage(null)}
      />
    </div>
  );
});
