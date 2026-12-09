import React, { useMemo, useState, useEffect } from 'react';
import {
  X,
  BarChart3,
  FileText,
  Folder,
  CheckSquare,
  Search,
  CopyCheck,
  HardDrive,
  Type,
  Pin,
} from 'lucide-react';
import { Note, SyncConfig } from '../types/note';
import { DuplicateScannerPanel } from './DuplicateScannerPanel';

interface VaultStatsModalProps {
  isOpen: boolean;
  onClose: () => void;
  notes: Note[];
  notebooks: string[];
  tags: string[];
  syncConfig: SyncConfig;
  onSelectNote: (id: string) => void;
  onSelectNotebook: (notebook: string) => void;
  onSelectTag: (tag: string) => void;
  onTrashNotesBatch: (ids: string[]) => Promise<void>;
  onMergeDuplicateNotes: (keepId: string, trashIds: string[], mergedUpdates: Partial<Note>) => Promise<void>;
}

type StatsTab = 'overview' | 'structure' | 'notes' | 'duplicates';

interface NoteMetrics {
  note: Note;
  words: number;
  tasksTotal: number;
  tasksDone: number;
  bytes: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimestamp(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function countMarkdownTables(text: string): number {
  if (!text || !text.includes('|')) return 0;
  const lines = text.split('\n');
  let tables = 0;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (
      !inFence &&
      i + 1 < lines.length &&
      /(^|[^\\])\|/.test(trimmed) &&
      !trimmed.startsWith('>') &&
      !/^#{1,6}\s/.test(trimmed)
    ) {
      const nextTrimmed = lines[i + 1].trim();
      if (nextTrimmed.includes('|')) {
        const stripped = nextTrimmed.replace(/^\|/, '').replace(/\|$/, '');
        const cells = stripped.split('|');
        if (cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()))) {
          tables++;
          i++;
          while (i + 1 < lines.length && /(^|[^\\])\|/.test(lines[i + 1].trim())) {
            i++;
          }
        }
      }
    }
  }
  return tables;
}

export const VaultStatsModal: React.FC<VaultStatsModalProps> = ({
  isOpen,
  onClose,
  notes,
  notebooks,
  tags,
  syncConfig,
  onSelectNote,
  onSelectNotebook,
  onSelectTag,
  onTrashNotesBatch,
  onMergeDuplicateNotes,
}) => {
  const [activeTab, setActiveTab] = useState<StatsTab>('overview');
  const [filterText, setFilterText] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const analytics = useMemo(() => {
    const activeNotes = notes.filter(n => !n.trash);
    const trashedNotes = notes.filter(n => n.trash);
    const pinnedNotes = activeNotes.filter(n => n.pinned);

    let totalWords = 0;
    let totalBytes = 0;
    let totalHeadings = 0;
    let totalTasks = 0;
    let completedTasks = 0;
    let totalCodeBlocks = 0;
    let totalTables = 0;
    let totalExternalUrls = 0;
    let totalImages = 0;

    const perNoteMetrics: NoteMetrics[] = [];
    const encoder = new TextEncoder();

    for (const n of activeNotes) {
      const text = n.content || '';
      const trimmed = text.trim();
      const words = trimmed ? trimmed.split(/\s+/).length : 0;
      const bytes = encoder.encode(text + (n.title || '')).length;

      const headings = (text.match(/^#{1,6}\s+.+/gm) || []).length;
      const pendingTasks = (text.match(/^\s*-\s+\[\s\]/gm) || []).length;
      const doneTasks = (text.match(/^\s*-\s+\[[xX]\]/gm) || []).length;
      const codeBlocks = Math.floor((text.match(/^```/gm) || []).length / 2);
      const tables = countMarkdownTables(text);
      const externalUrls = (text.match(/https?:\/\/[^\s)>\]]+/g) || []).length;
      const images = (text.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length;

      totalWords += words;
      totalBytes += bytes;
      totalHeadings += headings;
      totalTasks += pendingTasks + doneTasks;
      completedTasks += doneTasks;
      totalCodeBlocks += codeBlocks;
      totalTables += tables;
      totalExternalUrls += externalUrls;
      totalImages += images;

      perNoteMetrics.push({
        note: n,
        words,
        tasksTotal: pendingTasks + doneTasks,
        tasksDone: doneTasks,
        bytes,
      });
    }

    const notebookStats = notebooks
      .map(nb => {
        const subtree = perNoteMetrics.filter(
          m => m.note.notebook === nb || m.note.notebook.startsWith(`${nb}/`)
        );
        return {
          name: nb,
          subtreeCount: subtree.length,
          words: subtree.reduce((acc, m) => acc + m.words, 0),
          tasksOpen: subtree.reduce((acc, m) => acc + (m.tasksTotal - m.tasksDone), 0),
        };
      })
      .sort((a, b) => b.subtreeCount - a.subtreeCount || b.words - a.words);

    const tagStats = tags
      .map(tag => {
        const matched = perNoteMetrics.filter(m => m.note.tags?.includes(tag));
        return {
          name: tag,
          count: matched.length,
          words: matched.reduce((acc, m) => acc + m.words, 0),
        };
      })
      .sort((a, b) => b.count - a.count || b.words - a.words);

    const largestNotes = [...perNoteMetrics].sort((a, b) => b.words - a.words).slice(0, 12);
    const recentNotes = [...perNoteMetrics]
      .sort((a, b) => b.note.updatedAt - a.note.updatedAt)
      .slice(0, 12);

    const avgWords = activeNotes.length > 0 ? Math.round(totalWords / activeNotes.length) : 0;
    const taskCompletionPct = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

    return {
      activeCount: activeNotes.length,
      trashedCount: trashedNotes.length,
      pinnedCount: pinnedNotes.length,
      notebookCount: notebooks.length,
      tagCount: tags.length,
      totalWords,
      totalBytes,
      avgWords,
      totalHeadings,
      totalTasks,
      completedTasks,
      openTasks: totalTasks - completedTasks,
      taskCompletionPct,
      totalCodeBlocks,
      totalTables,
      totalExternalUrls,
      totalImages,
      notebookStats,
      tagStats,
      largestNotes,
      recentNotes,
    };
  }, [notes, notebooks, tags]);

  if (!isOpen) return null;

  const q = filterText.trim().toLowerCase();

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="p-4 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BarChart3 size={18} className="text-cyan-400 shrink-0" />
            <div>
              <h2 className="font-bold text-white text-sm leading-tight">
                Vault Statistics &amp; Key Information
              </h2>
              <div className="text-[11px] text-zinc-400 flex items-center gap-2 mt-0.5 tabular-nums">
                <span>{analytics.activeCount} notes</span>
                <span aria-hidden="true">·</span>
                <span>{analytics.notebookCount} notebooks</span>
                <span aria-hidden="true">·</span>
                <span>{analytics.totalWords.toLocaleString()} words</span>
                <span aria-hidden="true">·</span>
                <span>{formatBytes(analytics.totalBytes)}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setActiveTab('duplicates')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 border ${
                activeTab === 'duplicates'
                  ? 'bg-cyan-600/20 border-cyan-500 text-cyan-300'
                  : 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-200'
              }`}
              title="Scan vault for duplicate notes by title or SHA-256 content hash"
            >
              <CopyCheck size={13} className="text-cyan-400" />
              Scan for Duplicates
            </button>
            <button
              onClick={onClose}
              className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white"
              title="Close (ESC)"
              aria-label="Close Vault Statistics"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Navigation Tabs & Filter */}
        <div className="px-4 py-2.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 bg-zinc-950/50">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-lg">
            {(
              [
                { id: 'overview', label: 'Overview' },
                {
                  id: 'structure',
                  label: `Notebooks & Tags (${analytics.notebookCount + analytics.tagCount})`,
                },
                { id: 'notes', label: 'Largest & Recent' },
                { id: 'duplicates', label: 'Scan for Duplicates' },
              ] as { id: StatsTab; label: string }[]
            ).map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition whitespace-nowrap shrink-0 ${
                  activeTab === tab.id
                    ? 'bg-cyan-600 text-white'
                    : 'text-zinc-400 hover:text-white hover:bg-zinc-800/60'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-56">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={filterText}
              onChange={e => setFilterText(e.target.value)}
              placeholder="Filter stats..."
              className="w-full bg-zinc-900 border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs text-zinc-300">
          {activeTab === 'overview' && (
            <>
              {/* Core Vault Totals */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <FileText size={13} className="text-cyan-400" /> Total Notes
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                    {analytics.activeCount}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1 tabular-nums">
                    {analytics.pinnedCount} pinned · {analytics.trashedCount} trash
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <Folder size={13} className="text-cyan-400" /> Notebooks (Folders)
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                    {analytics.notebookCount}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1 tabular-nums">
                    {analytics.tagCount} tag{analytics.tagCount === 1 ? '' : 's'}
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <Type size={13} className="text-cyan-400" /> Total Words
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                    {analytics.totalWords.toLocaleString()}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1 tabular-nums">
                    avg {analytics.avgWords.toLocaleString()} words/note
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <HardDrive size={13} className="text-cyan-400" /> Storage Payload
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                    {formatBytes(analytics.totalBytes)}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1 uppercase font-mono">
                    {syncConfig.target}
                  </div>
                </div>
              </div>

              {/* Pinned Notes & Pending Tasks + Sync Info */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white flex items-center gap-1.5">
                      <CheckSquare size={14} className="text-cyan-400" /> Pinned Notes &amp; Pending Tasks
                    </span>
                    <span className="font-mono font-bold text-cyan-400 tabular-nums">
                      {analytics.openTasks} pending
                    </span>
                  </div>
                  <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-cyan-500 rounded-full transition-all"
                      style={{ width: `${analytics.taskCompletionPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums pt-0.5">
                    <span className="flex items-center gap-1">
                      <Pin size={11} className="text-cyan-400" /> {analytics.pinnedCount} pinned note(s)
                    </span>
                    <span>
                      {analytics.completedTasks} / {analytics.totalTasks} tasks done (
                      {analytics.taskCompletionPct}%)
                    </span>
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 space-y-2.5">
                  <div className="font-semibold text-white">Sync &amp; Storage Key Info</div>
                  <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                    <span className="text-zinc-400">Sync Provider</span>
                    <span className="text-right font-mono text-white uppercase">
                      {syncConfig.target}
                    </span>
                    <span className="text-zinc-400">E2EE Encryption</span>
                    <span className="text-right font-medium text-white">
                      {syncConfig.e2eeEnabled ? 'Enabled (AES-GCM-256)' : 'Disabled'}
                    </span>
                    <span className="text-zinc-400">Markdown Payload</span>
                    <span className="text-right font-mono text-white tabular-nums">
                      {formatBytes(analytics.totalBytes)}
                    </span>
                    <span className="text-zinc-400">Local Trash</span>
                    <span className="text-right font-mono text-white tabular-nums">
                      {analytics.trashedCount} note{analytics.trashedCount === 1 ? '' : 's'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Compact Content Breakdown */}
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4">
                <div className="font-semibold text-white mb-3">Content Breakdown</div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">
                      {analytics.totalHeadings}
                    </div>
                    <div className="text-[11px] text-zinc-400">Headings</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">
                      {analytics.totalCodeBlocks}
                    </div>
                    <div className="text-[11px] text-zinc-400">Code Blocks</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">
                      {analytics.totalTables}
                    </div>
                    <div className="text-[11px] text-zinc-400">Tables</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">
                      {analytics.totalImages}
                    </div>
                    <div className="text-[11px] text-zinc-400">Images</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">
                      {analytics.totalExternalUrls}
                    </div>
                    <div className="text-[11px] text-zinc-400">External Links</div>
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === 'structure' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Notebooks Table */}
              <div className="space-y-2">
                <div className="font-semibold text-white flex items-center gap-1.5">
                  <Folder size={14} className="text-cyan-400" /> Notebooks ({analytics.notebookCount})
                </div>
                <div className="border border-zinc-800 rounded-lg divide-y divide-zinc-800/80 bg-zinc-950/60 max-h-96 overflow-y-auto">
                  {analytics.notebookStats
                    .filter(nb => !q || nb.name.toLowerCase().includes(q))
                    .map(nb => (
                      <button
                        key={nb.name}
                        onClick={() => {
                          onSelectNotebook(nb.name);
                          onClose();
                        }}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 hover:bg-zinc-800/60 transition text-left"
                      >
                        <div className="min-w-0 pr-3">
                          <div className="text-white font-medium truncate">{nb.name}</div>
                          <div className="text-[11px] text-zinc-500 tabular-nums">
                            {nb.words.toLocaleString()} words
                            {nb.tasksOpen > 0 ? ` · ${nb.tasksOpen} open tasks` : ''}
                          </div>
                        </div>
                        <span className="font-mono text-cyan-400 tabular-nums shrink-0">
                          {nb.subtreeCount} notes
                        </span>
                      </button>
                    ))}
                </div>
              </div>

              {/* Tags Table */}
              <div className="space-y-2">
                <div className="font-semibold text-white flex items-center gap-1.5">
                  <span className="text-cyan-400 font-mono">#</span> Tags ({analytics.tagCount})
                </div>
                {analytics.tagStats.length === 0 ? (
                  <div className="text-zinc-500 py-8 border border-zinc-800 rounded-lg text-center">
                    No tags assigned to notes yet.
                  </div>
                ) : (
                  <div className="border border-zinc-800 rounded-lg divide-y divide-zinc-800/80 bg-zinc-950/60 max-h-96 overflow-y-auto">
                    {analytics.tagStats
                      .filter(t => !q || t.name.toLowerCase().includes(q))
                      .map(t => (
                        <button
                          key={t.name}
                          onClick={() => {
                            onSelectTag(t.name);
                            onClose();
                          }}
                          className="w-full flex items-center justify-between px-3.5 py-2.5 hover:bg-zinc-800/60 transition text-left"
                        >
                          <span className="text-white font-medium truncate">#{t.name}</span>
                          <span className="font-mono text-zinc-400 tabular-nums shrink-0">
                            {t.count} notes · {t.words.toLocaleString()}w
                          </span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'notes' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Largest Notes */}
              <div className="space-y-2">
                <div className="font-semibold text-white">Largest Notes by Word Count</div>
                <div className="border border-zinc-800 rounded-lg divide-y divide-zinc-800/80 bg-zinc-950/60">
                  {analytics.largestNotes
                    .filter(m => !q || m.note.title.toLowerCase().includes(q))
                    .map(m => (
                      <button
                        key={m.note.id}
                        onClick={() => {
                          onSelectNote(m.note.id);
                          onClose();
                        }}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 hover:bg-zinc-800/60 transition text-left"
                      >
                        <div className="min-w-0 pr-3">
                          <div className="text-white font-medium truncate">{m.note.title}</div>
                          <div className="text-[11px] text-zinc-500 truncate">
                            {m.note.notebook || 'All Notes'}
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums shrink-0">
                          <div className="text-cyan-400">{m.words.toLocaleString()}w</div>
                          <div className="text-[10px] text-zinc-500">{formatBytes(m.bytes)}</div>
                        </div>
                      </button>
                    ))}
                </div>
              </div>

              {/* Recently Modified */}
              <div className="space-y-2">
                <div className="font-semibold text-white">Recently Updated Notes</div>
                <div className="border border-zinc-800 rounded-lg divide-y divide-zinc-800/80 bg-zinc-950/60">
                  {analytics.recentNotes
                    .filter(m => !q || m.note.title.toLowerCase().includes(q))
                    .map(m => (
                      <button
                        key={m.note.id}
                        onClick={() => {
                          onSelectNote(m.note.id);
                          onClose();
                        }}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 hover:bg-zinc-800/60 transition text-left"
                      >
                        <div className="min-w-0 pr-3">
                          <div className="text-white font-medium truncate">{m.note.title}</div>
                          <div className="text-[11px] text-zinc-500 truncate">
                            {m.note.notebook || 'All Notes'} · rev {m.note.rev}
                          </div>
                        </div>
                        <span className="text-[11px] text-zinc-400 font-mono tabular-nums shrink-0">
                          {formatTimestamp(m.note.updatedAt)}
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'duplicates' && (
            <DuplicateScannerPanel
              notes={notes}
              filterQuery={q}
              onSelectNote={onSelectNote}
              onCloseModal={onClose}
              onTrashNotesBatch={onTrashNotesBatch}
              onMergeDuplicateNotes={onMergeDuplicateNotes}
            />
          )}
        </div>
      </div>
    </div>
  );
};
