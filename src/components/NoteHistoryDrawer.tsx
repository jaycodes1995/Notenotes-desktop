import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Clock,
  RotateCcw,
  Save,
  FileDiff,
  FileText,
  RefreshCw,
  Pin,
  Columns,
} from 'lucide-react';
import { Note, NoteVersion } from '../types/note';
import { buildSideBySideRows, computeLineDiff } from '../services/versionHistory';

interface NoteHistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  note: Note | null;
  loadVersions: (noteId: string) => Promise<NoteVersion[]>;
  onSaveSnapshot: (noteId: string) => Promise<NoteVersion | null>;
  onRestoreVersion: (noteId: string, version: NoteVersion) => Promise<void>;
  onTogglePinVersion: (noteId: string, versionId: string, isPinned: boolean) => Promise<void>;
}

const TRIGGER_BADGES: Record<NoteVersion['triggerType'], string> = {
  auto: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  manual: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  'pre-sync': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  restore: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
};

export const NoteHistoryDrawer: React.FC<NoteHistoryDrawerProps> = ({
  isOpen,
  onClose,
  note,
  loadVersions,
  onSaveSnapshot,
  onRestoreVersion,
  onTogglePinVersion,
}) => {
  const [versions, setVersions] = useState<NoteVersion[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [viewMode, setViewMode] = useState<'sideBySide' | 'inline' | 'snapshot'>('sideBySide');

  const refreshVersions = async (targetNoteId: string) => {
    setLoading(true);
    try {
      const list = await loadVersions(targetNoteId);
      setVersions(list);
      setSelectedId((prev) =>
        prev && list.some((v) => v.id === prev) ? prev : list[0]?.id || null
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && note?.id) {
      void refreshVersions(note.id);
    }
  }, [isOpen, note?.id]);

  const selectedVersion = useMemo(
    () => versions.find((v) => v.id === selectedId) || versions[0] || null,
    [versions, selectedId]
  );

  const diffLines = useMemo(() => {
    if (!selectedVersion || !note) return [];
    return computeLineDiff(selectedVersion.body, note.content);
  }, [selectedVersion, note]);

  const sideBySideRows = useMemo(() => buildSideBySideRows(diffLines), [diffLines]);

  const diffStats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.type === 'added') added++;
      else if (line.type === 'removed') removed++;
    }
    return { added, removed };
  }, [diffLines]);

  if (!isOpen || !note) return null;

  const handleSaveNow = async () => {
    setSaving(true);
    try {
      const created = await onSaveSnapshot(note.id);
      await refreshVersions(note.id);
      if (created) setSelectedId(created.id);
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (ver: NoteVersion, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const nextPinned = !ver.isPinned;
    setVersions((prev) =>
      prev.map((item) => (item.id === ver.id ? { ...item, isPinned: nextPinned } : item))
    );
    await onTogglePinVersion(note.id, ver.id, nextPinned);
  };

  const handleRestore = async () => {
    if (!selectedVersion) return;
    setRestoring(true);
    try {
      await onRestoreVersion(note.id, selectedVersion);
      await refreshVersions(note.id);
      onClose();
    } finally {
      setRestoring(false);
    }
  };

  const pinnedCount = versions.filter((v) => v.isPinned).length;
  const autoCount = versions.filter((v) => !v.isPinned && v.triggerType === 'auto').length;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-black/60 backdrop-blur-xs"
        aria-hidden="true"
      />

      {/* Slide-Over Panel */}
      <aside className="relative z-10 w-full sm:w-[560px] lg:w-[740px] max-w-full h-full bg-zinc-900 border-l border-zinc-800 shadow-2xl flex flex-col text-xs text-zinc-200">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 font-semibold text-white text-sm min-w-0">
            <Clock size={16} className="text-cyan-400 shrink-0" />
            <span className="truncate">Version History</span>
            <span className="text-[10px] bg-zinc-800 text-zinc-300 px-2 py-0.5 rounded-full font-mono shrink-0">
              {autoCount}/20 auto · {pinnedCount} pinned
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleSaveNow()}
              disabled={saving}
              className="px-2.5 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg text-[11px] font-medium flex items-center gap-1 transition"
            >
              {saving ? <RefreshCw size={12} className="animate-spin" /> : <Save size={12} />}
              Save Snapshot
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white"
              title="Close Version History"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Snapshot Timeline */}
        <div className="border-b border-zinc-800 max-h-56 overflow-y-auto px-4 py-3 shrink-0 bg-zinc-950/30">
          {loading ? (
            <div className="p-6 text-center text-zinc-500 flex items-center justify-center gap-2">
              <RefreshCw size={14} className="animate-spin text-cyan-400" />
              Loading version timeline...
            </div>
          ) : versions.length === 0 ? (
            <div className="p-5 text-center text-zinc-500 space-y-1.5">
              <p className="text-zinc-300 font-medium">No version snapshots yet</p>
              <p className="text-[11px] text-zinc-500 max-w-md mx-auto">
                Snapshots auto-save after 5 minutes idle (30+ chars changed), when switching notes or closing a tab after edits, or before a cloud sync overwrites this note.
              </p>
            </div>
          ) : (
            <div className="relative pl-5 space-y-1.5">
              {/* Vertical timeline line */}
              <div className="absolute left-1.5 top-2 bottom-2 w-px bg-zinc-800" aria-hidden="true" />

              {versions.map((ver) => {
                const isSelected = selectedVersion?.id === ver.id;
                return (
                  <div
                    key={ver.id}
                    onClick={() => setSelectedId(ver.id)}
                    className={`relative cursor-pointer rounded-lg px-3 py-2 border transition flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'bg-cyan-600/15 border-cyan-500/50'
                        : 'bg-zinc-900/70 border-zinc-800/80 hover:border-zinc-700'
                    }`}
                  >
                    {/* Timeline dot */}
                    <span
                      className={`absolute -left-[17px] top-3.5 w-2.5 h-2.5 rounded-full border-2 ${
                        ver.isPinned
                          ? 'bg-amber-400 border-zinc-900'
                          : isSelected
                          ? 'bg-cyan-400 border-zinc-900'
                          : 'bg-zinc-600 border-zinc-900'
                      }`}
                    />

                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span className="font-medium text-white truncate max-w-[220px] sm:max-w-[300px]">
                          {ver.title || 'Untitled Note'}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded border font-mono uppercase ${
                            TRIGGER_BADGES[ver.triggerType] || TRIGGER_BADGES.auto
                          }`}
                        >
                          {ver.triggerType}
                        </span>
                        {ver.isPinned && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded border bg-amber-500/15 border-amber-500/30 text-amber-300 flex items-center gap-0.5">
                            <Pin size={9} className="fill-amber-300" /> Milestone
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-zinc-400 tabular-nums">
                        {new Date(ver.savedAt).toLocaleString()}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[10px] font-mono text-zinc-500 tabular-nums">
                        {ver.body.length.toLocaleString()} chars
                      </span>
                      <button
                        type="button"
                        onClick={(e) => void handleTogglePin(ver, e)}
                        className={`p-1 rounded border transition ${
                          ver.isPinned
                            ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-amber-300'
                        }`}
                        title={ver.isPinned ? 'Unpin Milestone' : 'Pin Milestone (Protected from pruning)'}
                      >
                        <Pin size={12} className={ver.isPinned ? 'fill-amber-300' : ''} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Selected Snapshot Diff / Preview */}
        {selectedVersion ? (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="px-4 py-2.5 bg-zinc-950/70 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('sideBySide')}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] transition ${
                    viewMode === 'sideBySide'
                      ? 'bg-cyan-600 text-white'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Columns size={12} /> Side-by-Side
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('inline')}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] transition ${
                    viewMode === 'inline'
                      ? 'bg-cyan-600 text-white'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <FileDiff size={12} /> Inline Diff
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('snapshot')}
                  className={`px-2 py-1 rounded flex items-center gap-1 text-[11px] transition ${
                    viewMode === 'snapshot'
                      ? 'bg-cyan-600 text-white'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <FileText size={12} /> Full Snapshot
                </button>
              </div>

              <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
                <span className="text-red-400">-{diffStats.removed} snapshot</span>
                <span className="text-emerald-400">+{diffStats.added} current</span>
              </div>
            </div>

            {selectedVersion.title !== note.title && (
              <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/20 text-[11px] space-y-0.5 shrink-0">
                <div className="text-red-300 font-mono truncate">
                  - Snapshot title: {selectedVersion.title}
                </div>
                <div className="text-emerald-300 font-mono truncate">
                  + Current title: {note.title}
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3 bg-zinc-950 font-mono text-[11px] leading-relaxed">
              {viewMode === 'sideBySide' ? (
                sideBySideRows.length === 0 ? (
                  <div className="text-zinc-500 italic p-3">Empty snapshot</div>
                ) : (
                  <div className="border border-zinc-800 rounded-lg overflow-hidden">
                    <div className="grid grid-cols-2 bg-zinc-900 border-b border-zinc-800 text-[10px] font-sans font-semibold text-zinc-400">
                      <div className="px-2.5 py-1.5 border-r border-zinc-800">
                        Snapshot ({new Date(selectedVersion.savedAt).toLocaleTimeString()})
                      </div>
                      <div className="px-2.5 py-1.5">Current Note</div>
                    </div>
                    <div className="divide-y divide-zinc-900">
                      {sideBySideRows.map((row, idx) => (
                        <div key={idx} className="grid grid-cols-2">
                          <div
                            className={`px-2 py-0.5 border-r border-zinc-800 whitespace-pre-wrap break-words flex gap-2 ${
                              row.leftType === 'removed'
                                ? 'bg-red-500/15 text-red-300'
                                : row.leftType === 'empty'
                                ? 'bg-zinc-900/50 text-zinc-600'
                                : 'text-zinc-400'
                            }`}
                          >
                            <span className="w-6 text-right text-[10px] text-zinc-600 select-none shrink-0 tabular-nums">
                              {row.leftNum ?? ''}
                            </span>
                            <span className="min-w-0 flex-1">{row.leftText || ' '}</span>
                          </div>
                          <div
                            className={`px-2 py-0.5 whitespace-pre-wrap break-words flex gap-2 ${
                              row.rightType === 'added'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : row.rightType === 'empty'
                                ? 'bg-zinc-900/50 text-zinc-600'
                                : 'text-zinc-400'
                            }`}
                          >
                            <span className="w-6 text-right text-[10px] text-zinc-600 select-none shrink-0 tabular-nums">
                              {row.rightNum ?? ''}
                            </span>
                            <span className="min-w-0 flex-1">{row.rightText || ' '}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              ) : viewMode === 'inline' ? (
                diffLines.length === 0 ? (
                  <div className="text-zinc-500 italic p-3">Empty snapshot</div>
                ) : (
                  <div className="space-y-0.5">
                    {diffLines.map((line, idx) => (
                      <div
                        key={idx}
                        className={`px-2 py-0.5 rounded whitespace-pre-wrap break-words ${
                          line.type === 'added'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : line.type === 'removed'
                            ? 'bg-red-500/15 text-red-300'
                            : 'text-zinc-400'
                        }`}
                      >
                        <span className="inline-block w-4 select-none opacity-70">
                          {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                        </span>
                        {line.text || ' '}
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <pre className="whitespace-pre-wrap break-words text-zinc-300 p-1">
                  {selectedVersion.body || '(Empty note)'}
                </pre>
              )}
            </div>

            <div className="p-3 border-t border-zinc-800 bg-zinc-900 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] text-zinc-400 truncate">
                {selectedVersion.triggerType.toUpperCase()} · {new Date(selectedVersion.savedAt).toLocaleString()}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleTogglePin(selectedVersion)}
                  className={`px-3 py-2 rounded-lg border font-medium flex items-center gap-1.5 transition ${
                    selectedVersion.isPinned
                      ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                      : 'bg-zinc-800 border-zinc-700 text-zinc-200 hover:border-amber-500/40 hover:text-amber-300'
                  }`}
                >
                  <Pin size={13} className={selectedVersion.isPinned ? 'fill-amber-300' : ''} />
                  {selectedVersion.isPinned ? 'Pinned Milestone' : 'Pin Milestone'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRestore()}
                  disabled={restoring || Boolean(note.locked)}
                  className="px-3.5 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-lg font-medium flex items-center gap-1.5 transition"
                >
                  <RotateCcw size={13} />
                  {restoring ? 'Restoring...' : 'Restore This Version'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-zinc-500 p-6 text-center">
            Select a snapshot from the timeline above to inspect diffs, pin a milestone, or restore it.
          </div>
        )}
      </aside>
    </div>
  );
};
