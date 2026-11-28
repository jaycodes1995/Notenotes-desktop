import React, { useMemo, useState, useEffect } from 'react';
import {
  X,
  BarChart3,
  FileText,
  Folder,
  Hash,
  Link2,
  AlertTriangle,
  CheckSquare,
  Clock,
  Copy,
  Check,
  Plus,
  Search,
  ArrowUpRight,
  CopyCheck,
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
  onCreateSummaryNote: (title: string, notebook: string, content: string) => Promise<Note>;
  onTrashNotesBatch: (ids: string[]) => Promise<void>;
  onMergeDuplicateNotes: (keepId: string, trashIds: string[], mergedUpdates: Partial<Note>) => Promise<void>;
}

type StatsTab = 'overview' | 'links' | 'structure' | 'notes' | 'duplicates';

interface NoteMetrics {
  note: Note;
  words: number;
  chars: number;
  lines: number;
  headings: number;
  tasksTotal: number;
  tasksDone: number;
  outgoingLinks: string[];
  incomingCount: number;
  codeBlocks: number;
  externalUrls: number;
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
  onCreateSummaryNote,
  onTrashNotesBatch,
  onMergeDuplicateNotes,
}) => {
  const [activeTab, setActiveTab] = useState<StatsTab>('overview');
  const [filterText, setFilterText] = useState('');
  const [copied, setCopied] = useState(false);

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

    const titleToNote = new Map<string, Note>();
    for (const n of activeNotes) {
      titleToNote.set(n.title.trim().toLowerCase(), n);
    }

    const incomingCounter = new Map<string, number>();
    const rawOutgoing = new Map<string, string[]>();

    for (const n of activeNotes) {
      const links: string[] = [];
      const seen = new Set<string>();
      const matches = n.content.matchAll(/\[\[([^\]]+)\]\]/g);
      for (const m of matches) {
        const target = m[1].split('|')[0].trim();
        if (target && !seen.has(target.toLowerCase())) {
          seen.add(target.toLowerCase());
          links.push(target);
          const resolved = titleToNote.get(target.toLowerCase());
          if (resolved && resolved.id !== n.id) {
            incomingCounter.set(resolved.id, (incomingCounter.get(resolved.id) || 0) + 1);
          }
        }
      }
      rawOutgoing.set(n.id, links);
    }

    let totalWords = 0;
    let totalChars = 0;
    let totalCharsNoSpaces = 0;
    let totalLines = 0;
    let totalSentences = 0;
    let totalParagraphs = 0;
    let totalWordChars = 0;
    let totalBytes = 0;
    let totalHeadings = 0;
    let totalTasks = 0;
    let completedTasks = 0;
    let totalCodeBlocks = 0;
    let totalExternalUrls = 0;
    let totalImages = 0;
    let totalBlockquotes = 0;
    let totalWikiLinks = 0;
    let resolvedLinksCount = 0;

    const STOP_WORDS = new Set([
      'the', 'and', 'for', 'that', 'with', 'this', 'from', 'your', 'have', 'are',
      'was', 'were', 'will', 'not', 'but', 'you', 'all', 'can', 'had', 'her',
      'his', 'one', 'our', 'out', 'has', 'they', 'their', 'what', 'when', 'which',
      'who', 'how', 'use', 'into', 'than', 'then', 'them', 'these', 'those',
      'about', 'been', 'being', 'could', 'should', 'would', 'there', 'where',
      'while', 'also', 'more', 'some', 'such', 'only', 'just', 'like', 'very',
      'https', 'http', 'www', 'com',
    ]);
    const wordFreq = new Map<string, number>();

    const unresolvedMap = new Map<string, { target: string; sources: Note[] }>();
    const perNoteMetrics: NoteMetrics[] = [];

    for (const n of activeNotes) {
      const text = n.content || '';
      const trimmed = text.trim();
      const rawWords = trimmed ? trimmed.split(/\s+/) : [];
      const words = rawWords.length;
      const chars = text.length;
      const charsNoSpaces = text.replace(/\s/g, '').length;
      const lines = text ? text.split('\n').length : 0;
      const paragraphs = trimmed ? trimmed.split(/\n\s*\n/).filter(Boolean).length : 0;
      const sentences = trimmed ? trimmed.split(/[.!?]+(?:\s|$)/).filter(s => s.trim().length > 0).length : 0;
      const bytes = new TextEncoder().encode(text + n.title).length;

      const cleanTokens = text.toLowerCase().match(/[a-z0-9']{2,}/g) || [];
      for (const tok of cleanTokens) {
        totalWordChars += tok.length;
        if (!STOP_WORDS.has(tok) && !/^\d+$/.test(tok)) {
          wordFreq.set(tok, (wordFreq.get(tok) || 0) + 1);
        }
      }

      const headings = (text.match(/^#{1,6}\s+.+/gm) || []).length;
      const pendingTasks = (text.match(/^\s*-\s+\[\s\]/gm) || []).length;
      const doneTasks = (text.match(/^\s*-\s+\[[xX]\]/gm) || []).length;
      const codeBlocks = Math.floor((text.match(/^```/gm) || []).length / 2);
      const externalUrls = (text.match(/https?:\/\/[^\s)>\]]+/g) || []).length;
      const images = (text.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length;
      const blockquotes = (text.match(/^\s*>\s+/gm) || []).length;
      const outgoingLinks = rawOutgoing.get(n.id) || [];
      const incomingCount = incomingCounter.get(n.id) || 0;

      for (const target of outgoingLinks) {
        totalWikiLinks++;
        const key = target.toLowerCase();
        if (titleToNote.has(key)) {
          resolvedLinksCount++;
        } else {
          const existing = unresolvedMap.get(key) || { target, sources: [] };
          existing.sources.push(n);
          unresolvedMap.set(key, existing);
        }
      }

      totalWords += words;
      totalChars += chars;
      totalCharsNoSpaces += charsNoSpaces;
      totalLines += lines;
      totalSentences += sentences;
      totalParagraphs += paragraphs;
      totalBytes += bytes;
      totalHeadings += headings;
      totalTasks += pendingTasks + doneTasks;
      completedTasks += doneTasks;
      totalCodeBlocks += codeBlocks;
      totalExternalUrls += externalUrls;
      totalImages += images;
      totalBlockquotes += blockquotes;

      perNoteMetrics.push({
        note: n,
        words,
        chars,
        lines,
        headings,
        tasksTotal: pendingTasks + doneTasks,
        tasksDone: doneTasks,
        outgoingLinks,
        incomingCount,
        codeBlocks,
        externalUrls,
        bytes,
      });
    }

    const orphanNotes = perNoteMetrics.filter(
      m => m.incomingCount === 0 && m.outgoingLinks.length === 0
    );
    const deadEndNotes = perNoteMetrics.filter(
      m => m.incomingCount > 0 && m.outgoingLinks.length === 0
    );
    const hubNotes = [...perNoteMetrics]
      .filter(m => m.incomingCount + m.outgoingLinks.length > 0)
      .sort((a, b) => b.incomingCount + b.outgoingLinks.length - (a.incomingCount + a.outgoingLinks.length))
      .slice(0, 8);

    const notebookStats = notebooks.map(nb => {
      const direct = perNoteMetrics.filter(m => m.note.notebook === nb);
      const subtree = perNoteMetrics.filter(
        m => m.note.notebook === nb || m.note.notebook.startsWith(`${nb}/`)
      );
      return {
        name: nb,
        directCount: direct.length,
        subtreeCount: subtree.length,
        words: subtree.reduce((acc, m) => acc + m.words, 0),
        tasksOpen: subtree.reduce((acc, m) => acc + (m.tasksTotal - m.tasksDone), 0),
      };
    }).sort((a, b) => b.subtreeCount - a.subtreeCount || b.words - a.words);

    const tagStats = tags.map(tag => {
      const matched = perNoteMetrics.filter(m => m.note.tags?.includes(tag));
      return {
        name: tag,
        count: matched.length,
        words: matched.reduce((acc, m) => acc + m.words, 0),
      };
    }).sort((a, b) => b.count - a.count || b.words - a.words);

    const largestNotes = [...perNoteMetrics].sort((a, b) => b.words - a.words).slice(0, 12);
    const recentNotes = [...perNoteMetrics].sort((a, b) => b.note.updatedAt - a.note.updatedAt).slice(0, 12);

    const sortedWordCounts = perNoteMetrics.map(m => m.words).sort((a, b) => a - b);
    const medianWords =
      sortedWordCounts.length === 0
        ? 0
        : sortedWordCounts.length % 2 === 1
        ? sortedWordCounts[Math.floor(sortedWordCounts.length / 2)]
        : Math.round(
            (sortedWordCounts[sortedWordCounts.length / 2 - 1] +
              sortedWordCounts[sortedWordCounts.length / 2]) /
              2
          );

    const longestNote = largestNotes[0] || null;
    const shortestNote =
      perNoteMetrics.length > 0
        ? [...perNoteMetrics].sort((a, b) => a.words - b.words)[0]
        : null;

    const avgWords = activeNotes.length > 0 ? Math.round(totalWords / activeNotes.length) : 0;
    const avgWordLength = totalWords > 0 ? (totalWordChars / totalWords).toFixed(1) : '0.0';
    const readTimeMinutes = totalWords === 0 ? 0 : Math.max(1, Math.ceil(totalWords / 200));
    const speakTimeMinutes = totalWords === 0 ? 0 : Math.max(1, Math.ceil(totalWords / 130));
    const taskCompletionPct = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

    const wordBuckets = [
      { label: 'Short (<100w)', count: perNoteMetrics.filter(m => m.words < 100).length },
      { label: 'Medium (100–499w)', count: perNoteMetrics.filter(m => m.words >= 100 && m.words < 500).length },
      { label: 'Long (500–1499w)', count: perNoteMetrics.filter(m => m.words >= 500 && m.words < 1500).length },
      { label: 'Deep (1500+w)', count: perNoteMetrics.filter(m => m.words >= 1500).length },
    ];

    const topWords = Array.from(wordFreq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 18)
      .map(([word, count]) => ({ word, count }));

    return {
      activeCount: activeNotes.length,
      trashedCount: trashedNotes.length,
      pinnedCount: pinnedNotes.length,
      notebookCount: notebooks.length,
      tagCount: tags.length,
      totalWords,
      totalChars,
      totalCharsNoSpaces,
      totalLines,
      totalSentences,
      totalParagraphs,
      uniqueWordsCount: wordFreq.size,
      avgWordLength,
      medianWords,
      longestNote,
      shortestNote,
      totalBytes,
      avgWords,
      readTimeMinutes,
      speakTimeMinutes,
      wordBuckets,
      topWords,
      totalHeadings,
      totalTasks,
      completedTasks,
      openTasks: totalTasks - completedTasks,
      taskCompletionPct,
      totalCodeBlocks,
      totalExternalUrls,
      totalImages,
      totalBlockquotes,
      totalWikiLinks,
      resolvedLinksCount,
      unresolvedLinks: Array.from(unresolvedMap.values()),
      orphanNotes,
      deadEndNotes,
      hubNotes,
      notebookStats,
      tagStats,
      largestNotes,
      recentNotes,
    };
  }, [notes, notebooks, tags]);

  if (!isOpen) return null;

  const buildMarkdownReport = () => {
    const lines = [
      `# Vault Statistics & Key Information`,
      ``,
      `Generated on ${new Date().toLocaleString()}`,
      ``,
      `## Vault Summary`,
      `- **Active Notes**: ${analytics.activeCount} (${analytics.pinnedCount} pinned, ${analytics.trashedCount} in trash)`,
      `- **Notebooks**: ${analytics.notebookCount}`,
      `- **Tags**: ${analytics.tagCount}`,
      `- **Total Words**: ${analytics.totalWords.toLocaleString()} (avg ${analytics.avgWords}/note, median ${analytics.medianWords}/note, ${analytics.uniqueWordsCount.toLocaleString()} unique keywords)`,
      `- **Characters**: ${analytics.totalChars.toLocaleString()} (${analytics.totalCharsNoSpaces.toLocaleString()} without spaces)`,
      `- **Lines / Sentences / Paragraphs**: ${analytics.totalLines.toLocaleString()} / ${analytics.totalSentences.toLocaleString()} / ${analytics.totalParagraphs.toLocaleString()}`,
      `- **Markdown Size**: ${formatBytes(analytics.totalBytes)}`,
      `- **Reading / Speaking Time**: ~${analytics.readTimeMinutes} min read / ~${analytics.speakTimeMinutes} min speak`,
      ``,
      `## Knowledge Graph & Links`,
      `- **Total WikiLinks**: ${analytics.totalWikiLinks} (${analytics.resolvedLinksCount} resolved, ${analytics.unresolvedLinks.length} unresolved)`,
      `- **Orphan Notes (0 links)**: ${analytics.orphanNotes.length}`,
      ``,
      `## Tasks & Markdown Elements`,
      `- **Tasks**: ${analytics.completedTasks}/${analytics.totalTasks} completed (${analytics.taskCompletionPct}%)`,
      `- **Headings**: ${analytics.totalHeadings}`,
      `- **Code Blocks**: ${analytics.totalCodeBlocks}`,
      `- **External Links**: ${analytics.totalExternalUrls}`,
      `- **Images / Blockquotes**: ${analytics.totalImages} / ${analytics.totalBlockquotes}`,
      ``,
      `## Top Notebooks`,
      ...analytics.notebookStats.slice(0, 10).map(
        nb => `- **${nb.name}**: ${nb.subtreeCount} note(s), ${nb.words.toLocaleString()} words`
      ),
    ];
    return lines.join('\n');
  };

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(buildMarkdownReport());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleCreateOverviewNote = async () => {
    const created = await onCreateSummaryNote(
      'Vault Statistics Overview',
      'Inbox',
      buildMarkdownReport()
    );
    onSelectNote(created.id);
    onClose();
  };

  const q = filterText.trim().toLowerCase();

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="p-4 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BarChart3 size={18} className="text-cyan-400 shrink-0" />
            <div>
              <h2 className="font-bold text-white text-sm leading-tight">Vault Statistics & Key Information</h2>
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

          <div className="flex flex-wrap items-center gap-2">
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
              onClick={handleCopyReport}
              className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
              title="Copy Vault Report as Markdown"
            >
              {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
              {copied ? 'Copied' : 'Copy Markdown'}
            </button>
            <button
              onClick={handleCreateOverviewNote}
              className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
              title="Save an overview note into Inbox"
            >
              <Plus size={13} /> Save Overview Note
            </button>
            <button
              onClick={onClose}
              className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white"
              title="Close (ESC)"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Navigation Tabs & Filter */}
        <div className="px-4 py-2.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 bg-zinc-950/50">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-lg">
            {([
              { id: 'overview', label: 'Overview' },
              { id: 'links', label: `Links & Orphans (${analytics.orphanNotes.length + analytics.unresolvedLinks.length})` },
              { id: 'structure', label: `Notebooks & Tags (${analytics.notebookCount + analytics.tagCount})` },
              { id: 'notes', label: 'Largest & Recent' },
              { id: 'duplicates', label: 'Scan for Duplicates' },
            ] as { id: StatsTab; label: string }[]).map(tab => (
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
        <div className="flex-1 overflow-y-auto p-6 space-y-6 text-xs text-zinc-300">
          {activeTab === 'overview' && (
            <>
              {/* 4-column Key Metrics Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <FileText size={13} className="text-cyan-400" /> Active Notes
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">{analytics.activeCount}</div>
                  <div className="text-[11px] text-zinc-500 mt-1 tabular-nums">
                    {analytics.pinnedCount} pinned · {analytics.trashedCount} trash
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <Folder size={13} className="text-cyan-400" /> Notebooks & Tags
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                    {analytics.notebookCount} <span className="text-sm font-normal text-zinc-500">/ {analytics.tagCount}</span>
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1">
                    {analytics.notebookCount} folders · {analytics.tagCount} unique tags
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <Clock size={13} className="text-cyan-400" /> Volume & Read Time
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">
                    {analytics.totalWords.toLocaleString()}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1 tabular-nums">
                    ~{analytics.readTimeMinutes}m read · {analytics.avgWords} words/note
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3.5">
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                    <Link2 size={13} className="text-cyan-400" /> Graph Connections
                  </div>
                  <div className="text-2xl font-bold text-white mt-1 tabular-nums">{analytics.totalWikiLinks}</div>
                  <div className="text-[11px] text-zinc-500 mt-1 tabular-nums">
                    {analytics.resolvedLinksCount} linked · {analytics.orphanNotes.length} orphans
                  </div>
                </div>
              </div>

              {/* Tasks Progress & Markdown Elements */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white flex items-center gap-1.5">
                      <CheckSquare size={14} className="text-cyan-400" /> Task Completion
                    </span>
                    <span className="font-mono font-bold text-cyan-400 tabular-nums">
                      {analytics.completedTasks} / {analytics.totalTasks} ({analytics.taskCompletionPct}%)
                    </span>
                  </div>
                  <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-cyan-500 rounded-full transition-all"
                      style={{ width: `${analytics.taskCompletionPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums pt-1">
                    <span>{analytics.openTasks} open task(s) remaining</span>
                    <span>{analytics.completedTasks} completed</span>
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 space-y-2.5">
                  <div className="font-semibold text-white">Sync & Storage Key Info</div>
                  <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                    <span className="text-zinc-400">Sync Provider</span>
                    <span className="text-right font-mono text-white uppercase">{syncConfig.target}</span>
                    <span className="text-zinc-400">E2EE Encryption</span>
                    <span className="text-right font-medium text-white">
                      {syncConfig.e2eeEnabled ? 'Enabled (AES-GCM-256)' : 'Disabled'}
                    </span>
                    <span className="text-zinc-400">Total Characters</span>
                    <span className="text-right font-mono text-white tabular-nums">{analytics.totalChars.toLocaleString()}</span>
                    <span className="text-zinc-400">Markdown Payload Size</span>
                    <span className="text-right font-mono text-white tabular-nums">{formatBytes(analytics.totalBytes)}</span>
                  </div>
                </div>
              </div>

              {/* Words, Text & Vocabulary Metrics */}
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">Words, Text & Vocabulary Metrics</span>
                  <span className="text-[11px] text-zinc-400 tabular-nums">
                    ~{analytics.readTimeMinutes}m read · ~{analytics.speakTimeMinutes}m speak
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                  <div className="border border-zinc-800/80 rounded-lg py-2 px-2">
                    <div className="text-base font-bold text-white font-mono tabular-nums">
                      {analytics.totalCharsNoSpaces.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-zinc-400">Chars (no spaces)</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2 px-2">
                    <div className="text-base font-bold text-white font-mono tabular-nums">
                      {analytics.totalLines.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-zinc-400">Total Lines</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2 px-2">
                    <div className="text-base font-bold text-white font-mono tabular-nums">
                      {analytics.totalSentences.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-zinc-400">Sentences</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2 px-2">
                    <div className="text-base font-bold text-white font-mono tabular-nums">
                      {analytics.totalParagraphs.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-zinc-400">Paragraphs</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2 px-2">
                    <div className="text-base font-bold text-white font-mono tabular-nums">
                      {analytics.uniqueWordsCount.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-zinc-400">Unique Keywords</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2 px-2">
                    <div className="text-base font-bold text-white font-mono tabular-nums">
                      {analytics.medianWords.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-zinc-400">Median Words/Note</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2 px-2">
                    <div className="text-base font-bold text-white font-mono tabular-nums">
                      {analytics.avgWordLength}
                    </div>
                    <div className="text-[11px] text-zinc-400">Avg Word Length</div>
                  </div>
                  <button
                    onClick={() => {
                      if (analytics.longestNote) {
                        onSelectNote(analytics.longestNote.note.id);
                        onClose();
                      }
                    }}
                    disabled={!analytics.longestNote}
                    className="border border-zinc-800/80 hover:border-cyan-500/60 rounded-lg py-2 px-2 transition text-center"
                    title={analytics.longestNote ? `Open "${analytics.longestNote.note.title}"` : undefined}
                  >
                    <div className="text-base font-bold text-cyan-400 font-mono tabular-nums">
                      {analytics.longestNote ? analytics.longestNote.words.toLocaleString() : 0}w
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      Longest{analytics.longestNote ? `: ${analytics.longestNote.note.title}` : ''}
                    </div>
                  </button>
                </div>
              </div>

              {/* Note Length Distribution & Top Frequent Words */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 space-y-2.5">
                  <div className="font-semibold text-white">Note Word-Length Distribution</div>
                  <div className="space-y-2">
                    {analytics.wordBuckets.map(bucket => {
                      const pct =
                        analytics.activeCount > 0
                          ? Math.round((bucket.count / analytics.activeCount) * 100)
                          : 0;
                      return (
                        <div key={bucket.label} className="space-y-1">
                          <div className="flex justify-between text-[11px] tabular-nums">
                            <span className="text-zinc-300">{bucket.label}</span>
                            <span className="font-mono text-zinc-400">
                              {bucket.count} notes ({pct}%)
                            </span>
                          </div>
                          <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-cyan-500 rounded-full"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4 space-y-2.5">
                  <div className="font-semibold text-white">Top Repeated Words Across Vault</div>
                  {analytics.topWords.length === 0 ? (
                    <div className="text-zinc-500 italic py-4">Not enough words yet.</div>
                  ) : (
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] tabular-nums">
                      {analytics.topWords.slice(0, 12).map(item => (
                        <div
                          key={item.word}
                          className="flex items-center justify-between border-b border-zinc-800/60 pb-1"
                        >
                          <span className="text-zinc-300 truncate">{item.word}</span>
                          <span className="font-mono text-cyan-400">{item.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Markdown Syntax Inventory (Obsidian/Joplin plugin style) */}
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-4">
                <div className="font-semibold text-white mb-3">Markdown Content Breakdown</div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">{analytics.totalHeadings}</div>
                    <div className="text-[11px] text-zinc-400">Headings</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">{analytics.totalCodeBlocks}</div>
                    <div className="text-[11px] text-zinc-400">Code Blocks</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">{analytics.totalExternalUrls}</div>
                    <div className="text-[11px] text-zinc-400">External URLs</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">{analytics.totalImages}</div>
                    <div className="text-[11px] text-zinc-400">Images</div>
                  </div>
                  <div className="border border-zinc-800/80 rounded-lg py-2.5 px-2">
                    <div className="text-lg font-bold text-white font-mono tabular-nums">{analytics.totalBlockquotes}</div>
                    <div className="text-[11px] text-zinc-400">Blockquotes</div>
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === 'links' && (
            <div className="space-y-6">
              {/* Top Connected Hub Notes */}
              <div className="space-y-2">
                <div className="font-semibold text-white flex items-center justify-between">
                  <span>Most Connected Hub Notes</span>
                  <span className="text-[11px] text-zinc-500 font-normal">Incoming + Outgoing WikiLinks</span>
                </div>
                {analytics.hubNotes.length === 0 ? (
                  <div className="text-zinc-500 italic py-4 border border-zinc-800 rounded-lg text-center">
                    No WikiLinks found yet. Connect notes using [[Note Title]].
                  </div>
                ) : (
                  <div className="border border-zinc-800 rounded-lg divide-y divide-zinc-800/80 bg-zinc-950/60">
                    {analytics.hubNotes
                      .filter(h => !q || h.note.title.toLowerCase().includes(q))
                      .map(h => (
                        <button
                          key={h.note.id}
                          onClick={() => {
                            onSelectNote(h.note.id);
                            onClose();
                          }}
                          className="w-full flex items-center justify-between px-3.5 py-2.5 hover:bg-zinc-800/60 transition text-left"
                        >
                          <div className="min-w-0 pr-3">
                            <div className="font-medium text-white truncate flex items-center gap-1.5">
                              {h.note.title}
                              <ArrowUpRight size={12} className="text-zinc-500" />
                            </div>
                            <div className="text-[11px] text-zinc-500">{h.note.notebook}</div>
                          </div>
                          <div className="flex items-center gap-4 text-[11px] font-mono tabular-nums shrink-0">
                            <span className="text-emerald-400">{h.incomingCount} in</span>
                            <span className="text-cyan-400">{h.outgoingLinks.length} out</span>
                          </div>
                        </button>
                      ))}
                  </div>
                )}
              </div>

              {/* Unresolved WikiLinks */}
              <div className="space-y-2">
                <div className="font-semibold text-white flex items-center gap-1.5">
                  <AlertTriangle size={14} className="text-amber-400" />
                  Unresolved Links ({analytics.unresolvedLinks.length})
                </div>
                {analytics.unresolvedLinks.length === 0 ? (
                  <div className="text-zinc-500 py-4 border border-zinc-800 rounded-lg text-center">
                    All WikiLinks point to existing notes.
                  </div>
                ) : (
                  <div className="border border-zinc-800 rounded-lg divide-y divide-zinc-800/80 bg-zinc-950/60">
                    {analytics.unresolvedLinks
                      .filter(u => !q || u.target.toLowerCase().includes(q))
                      .map((u, idx) => (
                        <div key={idx} className="flex items-center justify-between px-3.5 py-2.5 gap-3">
                          <div className="min-w-0">
                            <div className="font-mono text-amber-400 truncate">[[{u.target}]]</div>
                            <div className="text-[11px] text-zinc-500 truncate">
                              Referenced in: {u.sources.map(s => s.title).join(', ')}
                            </div>
                          </div>
                          <button
                            onClick={async () => {
                              const created = await onCreateSummaryNote(u.target, 'Inbox', `# ${u.target}\n\n`);
                              onSelectNote(created.id);
                              onClose();
                            }}
                            className="px-2.5 py-1 bg-zinc-800 hover:bg-cyan-600 text-zinc-200 hover:text-white rounded text-[11px] font-medium transition shrink-0"
                          >
                            Create Note
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {/* Orphan Notes */}
              <div className="space-y-2">
                <div className="font-semibold text-white">
                  Orphan Notes — 0 Incoming & 0 Outgoing Links ({analytics.orphanNotes.length})
                </div>
                {analytics.orphanNotes.length === 0 ? (
                  <div className="text-zinc-500 py-4 border border-zinc-800 rounded-lg text-center">
                    No orphan notes — every note is connected to your graph.
                  </div>
                ) : (
                  <div className="border border-zinc-800 rounded-lg divide-y divide-zinc-800/80 bg-zinc-950/60 max-h-56 overflow-y-auto">
                    {analytics.orphanNotes
                      .filter(m => !q || m.note.title.toLowerCase().includes(q))
                      .map(m => (
                        <button
                          key={m.note.id}
                          onClick={() => {
                            onSelectNote(m.note.id);
                            onClose();
                          }}
                          className="w-full flex items-center justify-between px-3.5 py-2 hover:bg-zinc-800/60 transition text-left"
                        >
                          <span className="text-zinc-200 truncate">{m.note.title}</span>
                          <span className="text-[11px] text-zinc-500 font-mono tabular-nums shrink-0">
                            {m.note.notebook} · {m.words}w
                          </span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            </div>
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
                            {nb.words.toLocaleString()} words{nb.tasksOpen > 0 ? ` · ${nb.tasksOpen} open tasks` : ''}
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
                  <Hash size={14} className="text-cyan-400" /> Tags ({analytics.tagCount})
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
                          <div className="text-[11px] text-zinc-500 truncate">{m.note.notebook}</div>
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
                            {m.note.notebook} · rev {m.note.rev}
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
