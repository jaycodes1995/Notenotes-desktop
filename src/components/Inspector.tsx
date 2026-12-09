import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Link2, BookOpen, Hash, PanelRightClose, Puzzle } from 'lucide-react';
import { Note, BacklinkInfo } from '../types/note';
import { usePluginRuntime } from '../services/plugins/pluginManager';
import { getLastEditorActivityAt } from '../services/performanceMode';

interface InspectorProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  activeNote: Note | null;
  outgoingWikilinks: string[];
  incomingBacklinks: BacklinkInfo[];
  onSelectNoteByTitle: (title: string) => void;
  onJumpToHeading: (headingText: string, lineIndex: number) => void;
  onOpenStatsModal: () => void;
  onRunPluginEditorAction?: (actionKey: string) => void;
  lowPerformanceMode?: boolean;
  width?: number;
}

export const Inspector: React.FC<InspectorProps> = React.memo(({
  isOpen,
  onToggleOpen,
  activeNote,
  outgoingWikilinks,
  incomingBacklinks,
  onSelectNoteByTitle,
  onJumpToHeading,
  onOpenStatsModal,
  onRunPluginEditorAction,
  lowPerformanceMode = false,
  width = 280,
}) => {
  const pluginRuntime = usePluginRuntime();
  // Throttle note text parsing; in Low-Performance Mode, pause recalculation until typing fully stops
  const [debouncedContent, setDebouncedContent] = useState<string>(() => activeNote?.content || '');
  const prevNoteIdRef = useRef<string | undefined>(activeNote?.id);
  const latestContentRef = useRef<string>(activeNote?.content || '');
  latestContentRef.current = activeNote?.content || '';

  useEffect(() => {
    if (!isOpen || !activeNote) return;

    const nextContent = activeNote.content || '';
    if (activeNote.id !== prevNoteIdRef.current) {
      prevNoteIdRef.current = activeNote.id;
      setDebouncedContent(nextContent);
      return;
    }

    if (!lowPerformanceMode) {
      const timer = setTimeout(() => {
        setDebouncedContent(nextContent);
      }, 250);
      return () => clearTimeout(timer);
    }

    const IDLE_STOP_MS = 1000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleIdleCheck = () => {
      const elapsed = Date.now() - getLastEditorActivityAt();
      const waitMs = elapsed >= IDLE_STOP_MS ? IDLE_STOP_MS : IDLE_STOP_MS - elapsed;
      timer = setTimeout(() => {
        const sinceLastKey = Date.now() - getLastEditorActivityAt();
        if (sinceLastKey < IDLE_STOP_MS) {
          scheduleIdleCheck();
          return;
        }
        setDebouncedContent(latestContentRef.current);
      }, waitMs);
    };

    scheduleIdleCheck();

    const flushInspectorNow = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      setDebouncedContent(latestContentRef.current);
    };

    window.addEventListener('notenotes:flush-editor', flushInspectorNow);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('notenotes:flush-editor', flushInspectorNow);
    };
  }, [activeNote?.content, activeNote?.id, isOpen, lowPerformanceMode]);

  // Word count, characters, lines, sentences, paragraphs & reading time
  const stats = useMemo(() => {
    const text = debouncedContent;
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    const charsNoSpaces = text.replace(/\s/g, '').length;
    const lines = text ? text.split('\n').length : 0;
    const paragraphs = trimmed ? trimmed.split(/\n\s*\n/).filter(Boolean).length : 0;
    const sentences = trimmed ? trimmed.split(/[.!?]+(?:\s|$)/).filter(s => s.trim().length > 0).length : 0;
    const readTime = words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));
    return { words, chars, charsNoSpaces, lines, paragraphs, sentences, readTime };
  }, [debouncedContent]);

  // Table of Contents with lineIndex tracking (skipping fenced code blocks)
  const toc = useMemo(() => {
    const text = debouncedContent;
    const lines = text.split('\n');
    const headings: { level: number; text: string; lineIndex: number }[] = [];
    let inFence = false;
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;
      const match = line.match(/^(#{1,3})\s+(.+)$/);
      if (match) {
        headings.push({
          level: match[1].length,
          text: match[2].replace(/[*_`~]/g, '').trim(),
          lineIndex: idx,
        });
      }
    });
    return headings;
  }, [debouncedContent]);

  if (!isOpen || !activeNote) return null;

  return (
    <>
      <div
        onClick={onToggleOpen}
        className="md:hidden fixed inset-0 bg-black/60 z-30"
        aria-hidden="true"
      />
      <div
        style={{ '--inspector-width': `${width}px` } as React.CSSProperties}
        className="fixed inset-y-0 right-0 z-40 md:static md:z-auto w-72 md:w-[var(--inspector-width)] max-w-[85vw] md:max-w-none overflow-hidden bg-zinc-900 border-l border-zinc-800 flex flex-col h-full text-zinc-300 text-xs select-none shrink-0 shadow-2xl md:shadow-none"
      >
        {/* Inspector Header — 44px continuous border */}
        <div className="h-[44px] px-3 border-b border-zinc-800 flex items-center justify-between font-semibold text-white shrink-0">
          <span className="flex items-center gap-1.5"><FileText size={14} className="text-cyan-400" /> Note Inspector</span>
          <button onClick={onToggleOpen} className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white" title="Close Inspector">
            <PanelRightClose size={15} />
          </button>
        </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-6">
        {/* Statistics */}
        <div className="bg-zinc-950/60 p-3 rounded-lg border border-zinc-800/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Note Statistics</span>
            <button
              onClick={onOpenStatsModal}
              className="text-[10px] text-cyan-400 hover:underline font-medium"
            >
              Vault Stats →
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
            <div className="bg-zinc-900 p-2 rounded">
              <div className="text-white font-bold text-sm font-mono">{stats.words.toLocaleString()}</div>
              <div className="text-[10px] text-zinc-500">Words</div>
            </div>
            <div className="bg-zinc-900 p-2 rounded">
              <div className="text-white font-bold text-sm font-mono">{stats.chars.toLocaleString()}</div>
              <div className="text-[10px] text-zinc-500">Chars</div>
            </div>
            <div className="bg-zinc-900 p-2 rounded">
              <div className="text-white font-bold text-sm font-mono">{stats.readTime}m</div>
              <div className="text-[10px] text-zinc-500">Read</div>
            </div>
            <div className="bg-zinc-900 p-2 rounded">
              <div className="text-white font-bold text-sm font-mono">{stats.lines.toLocaleString()}</div>
              <div className="text-[10px] text-zinc-500">Lines</div>
            </div>
            <div className="bg-zinc-900 p-2 rounded">
              <div className="text-white font-bold text-sm font-mono">{stats.paragraphs.toLocaleString()}</div>
              <div className="text-[10px] text-zinc-500">Paras</div>
            </div>
            <div className="bg-zinc-900 p-2 rounded">
              <div className="text-white font-bold text-sm font-mono">{stats.sentences.toLocaleString()}</div>
              <div className="text-[10px] text-zinc-500">Sentences</div>
            </div>
          </div>
          <div className="text-[10px] text-zinc-500 flex justify-between px-0.5 tabular-nums">
            <span>No spaces: {stats.charsNoSpaces.toLocaleString()}</span>
            <span>Rev {activeNote.rev}</span>
          </div>
        </div>

        {/* Table of Contents (Clickable Jump) */}
        <div>
          <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-2 flex items-center gap-1">
            <BookOpen size={13} /> Table of Contents
          </div>
          {toc.length === 0 ? (
            <div className="text-zinc-500 text-[11px] italic">No headings found</div>
          ) : (
            <div className="space-y-0.5 pl-0.5">
              {toc.map((h, i) => (
                <button
                  key={`${h.lineIndex}_${i}`}
                  type="button"
                  onClick={() => onJumpToHeading(h.text, h.lineIndex)}
                  style={{ paddingLeft: `${6 + (h.level - 1) * 12}px` }}
                  className="w-full text-left text-zinc-400 hover:text-cyan-400 hover:bg-zinc-800/50 rounded px-1.5 py-1 truncate transition block"
                  title={`Jump to "${h.text}"`}
                >
                  • {h.text}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Outgoing Links */}
        <div>
          <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-2 flex items-center gap-1">
            <Link2 size={13} /> Outgoing WikiLinks ({outgoingWikilinks.length})
          </div>
          {outgoingWikilinks.length === 0 ? (
            <div className="text-zinc-500 text-[11px] italic">No outgoing links</div>
          ) : (
            <div className="space-y-1">
              {outgoingWikilinks.map((link, i) => (
                <button
                  key={i}
                  onClick={() => onSelectNoteByTitle(link)}
                  className="w-full text-left text-cyan-400 hover:underline truncate py-1 px-2 rounded hover:bg-zinc-800/50"
                >
                  [[{link}]]
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Incoming Backlinks */}
        <div>
          <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-2 flex items-center gap-1">
            <Hash size={13} /> Incoming Backlinks ({incomingBacklinks.length})
          </div>
          {incomingBacklinks.length === 0 ? (
            <div className="text-zinc-500 text-[11px] italic">No incoming backlinks</div>
          ) : (
            <div className="space-y-2">
              {incomingBacklinks.map((b, i) => (
                <div key={i} className="bg-zinc-950/50 p-2.5 rounded-lg border border-zinc-800/80">
                  <div className="font-semibold text-white mb-1">{b.sourceTitle}</div>
                  <p className="text-[11px] text-zinc-400 line-clamp-2">{b.snippet}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Community Plugin Actions (zero overhead when disabled) */}
        {pluginRuntime.communityPluginsEnabled && pluginRuntime.editorActions.length > 0 && (
          <div>
            <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-2 flex items-center gap-1">
              <Puzzle size={13} className="text-cyan-400" /> Plugin Actions ({pluginRuntime.editorActions.length})
            </div>
            <div className="space-y-1">
              {pluginRuntime.editorActions.map(action => (
                <button
                  key={action.key}
                  type="button"
                  onClick={() => onRunPluginEditorAction?.(action.key)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-950/70 hover:bg-zinc-800 border border-zinc-800/80 text-zinc-200 hover:text-white transition text-left"
                  title={action.shortcut ? `${action.label} (${action.shortcut})` : action.label}
                >
                  <span className="truncate font-medium">{action.label}</span>
                  {action.shortcut && (
                    <span className="text-[10px] font-mono text-zinc-500 shrink-0">{action.shortcut}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      </div>
    </>
  );
});
