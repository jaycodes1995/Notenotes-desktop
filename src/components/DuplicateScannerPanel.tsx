import React, { useState, useEffect, useCallback } from 'react';
import {
  CopyCheck,
  Search,
  Trash2,
  GitMerge,
  RefreshCw,
  CheckCircle2,
  ArrowUpRight,
  ShieldCheck,
  FileDiff,
} from 'lucide-react';
import { Note } from '../types/note';
import { ToggleSwitch } from './ToggleSwitch';
import {
  buildMergedNoteUpdates,
  DuplicateGroup,
  DuplicateScanResult,
  scanVaultForDuplicates,
} from '../services/duplicateScanner';

interface DuplicateScannerPanelProps {
  notes: Note[];
  filterQuery: string;
  onSelectNote: (id: string) => void;
  onCloseModal: () => void;
  onTrashNotesBatch: (ids: string[]) => Promise<void>;
  onMergeDuplicateNotes: (keepId: string, trashIds: string[], mergedUpdates: Partial<Note>) => Promise<void>;
}

function wordCount(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

export const DuplicateScannerPanel: React.FC<DuplicateScannerPanelProps> = ({
  notes,
  filterQuery,
  onSelectNote,
  onCloseModal,
  onTrashNotesBatch,
  onMergeDuplicateNotes,
}) => {
  const [scanResult, setScanResult] = useState<DuplicateScanResult | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [selectedRightByGroup, setSelectedRightByGroup] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [matchByHashOnly, setMatchByHashOnly] = useState<boolean>(true);

  const runScan = useCallback(async () => {
    setIsScanning(true);
    try {
      const res = await scanVaultForDuplicates(notes, matchByHashOnly);
      setScanResult(res);
    } finally {
      setIsScanning(false);
    }
  }, [notes, matchByHashOnly]);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  const handleKeepNewest = async (group: DuplicateGroup) => {
    const [newest, ...older] = group.notes;
    if (older.length === 0) return;
    setBusyGroupId(group.id);
    setStatusMessage(null);
    try {
      await onTrashNotesBatch(older.map(n => n.id));
      setStatusMessage(
        `Kept "${newest.title}" (${newest.notebook || 'All Notes'}) and moved ${older.length} older duplicate(s) to Trash.`
      );
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleMergeGroup = async (group: DuplicateGroup) => {
    const [newest, ...older] = group.notes;
    if (older.length === 0 || !scanResult) return;
    setBusyGroupId(group.id);
    setStatusMessage(null);
    try {
      const updates = buildMergedNoteUpdates(newest, older, scanResult.hashesById);
      await onMergeDuplicateNotes(
        newest.id,
        older.map(n => n.id),
        updates
      );
      setStatusMessage(
        `Merged ${group.notes.length} copies into "${newest.title}" and moved ${older.length} older duplicate(s) to Trash.`
      );
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleKeepNewestAll = async () => {
    if (!scanResult || scanResult.groups.length === 0) return;
    setBusyGroupId('__all__');
    setStatusMessage(null);
    try {
      const allOlderIds = scanResult.groups.flatMap(g => g.notes.slice(1).map(n => n.id));
      await onTrashNotesBatch(allOlderIds);
      setStatusMessage(
        `Cleaned ${scanResult.groups.length} duplicate group(s): moved ${allOlderIds.length} older copy(s) to Trash.`
      );
    } finally {
      setBusyGroupId(null);
    }
  };

  const visibleGroups = (scanResult?.groups || []).filter(g => {
    if (!filterQuery) return true;
    return g.notes.some(
      n =>
        n.title.toLowerCase().includes(filterQuery) ||
        n.notebook.toLowerCase().includes(filterQuery) ||
        n.content.toLowerCase().includes(filterQuery)
    );
  });

  const totalExtraCopies = visibleGroups.reduce((acc, g) => acc + Math.max(0, g.notes.length - 1), 0);

  return (
    <div className="space-y-5">
      {/* Scanner Control Bar */}
      <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="font-semibold text-white text-sm flex items-center gap-2">
            <CopyCheck size={16} className="text-cyan-400" />
            <span>Duplicate Note Scanner (Title & SHA-256 Content Hash)</span>
          </div>
          <p className="text-[11px] text-zinc-400">
            Groups active notes sharing identical SHA-256 trimmed Markdown body.
            Ignores <span className="font-mono text-zinc-300">.obsidian</span>, <span className="font-mono text-zinc-300">.trash</span>, and screenshot-only notes.
          </p>
          <div className="flex items-center gap-2 pt-1.5">
            <ToggleSwitch
              checked={matchByHashOnly}
              onChange={setMatchByHashOnly}
              ariaLabel="Match by Exact Content Hash Only"
            />
            <span className="text-[11px] text-zinc-300 font-medium">Match by Exact Content Hash Only (Recommended)</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {visibleGroups.length > 1 && (
            <button
              type="button"
              onClick={handleKeepNewestAll}
              disabled={busyGroupId !== null}
              className="px-3 py-1.5 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
            >
              <Trash2 size={13} /> Keep Newest & Trash All Older ({totalExtraCopies})
            </button>
          )}
          <button
            type="button"
            onClick={() => void runScan()}
            disabled={isScanning}
            className="px-3.5 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
          >
            {isScanning ? <RefreshCw size={13} className="animate-spin" /> : <Search size={13} />}
            {isScanning ? 'Scanning SHA-256...' : 'Scan for Duplicates'}
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      {scanResult && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
          <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg py-2.5 px-3">
            <div className="text-lg font-bold text-white font-mono tabular-nums">{scanResult.scannedCount}</div>
            <div className="text-[11px] text-zinc-400">Notes Scanned</div>
          </div>
          <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg py-2.5 px-3">
            <div className="text-lg font-bold text-zinc-300 font-mono tabular-nums">{scanResult.ignoredCount}</div>
            <div className="text-[11px] text-zinc-400">Ignored (Trash / .obsidian)</div>
          </div>
          <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg py-2.5 px-3">
            <div className={`text-lg font-bold font-mono tabular-nums ${visibleGroups.length > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
              {visibleGroups.length}
            </div>
            <div className="text-[11px] text-zinc-400">Duplicate Groups</div>
          </div>
          <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg py-2.5 px-3">
            <div className={`text-lg font-bold font-mono tabular-nums ${totalExtraCopies > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
              {totalExtraCopies}
            </div>
            <div className="text-[11px] text-zinc-400">Extra Copies</div>
          </div>
        </div>
      )}

      {statusMessage && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 px-3.5 py-2.5 rounded-lg flex items-center gap-2 text-xs">
          <CheckCircle2 size={15} className="shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Results */}
      {scanResult && visibleGroups.length === 0 ? (
        <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-10 text-center space-y-2">
          <ShieldCheck size={28} className="text-emerald-400 mx-auto" />
          <div className="font-semibold text-white text-sm">No Duplicate Notes Detected</div>
          <p className="text-zinc-400 text-xs max-w-md mx-auto">
            All {scanResult.scannedCount} active notes have unique titles and unique SHA-256 content hashes.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {visibleGroups.map(group => {
            const leftNote = group.notes[0];
            const candidateRights = group.notes.slice(1);
            const selectedRightId = selectedRightByGroup[group.id];
            const rightNote =
              candidateRights.find(n => n.id === selectedRightId) || candidateRights[0];
            const leftHash = scanResult?.hashesById[leftNote.id] || '';
            const rightHash = rightNote ? scanResult?.hashesById[rightNote.id] || '' : '';
            const pairIdentical = Boolean(leftHash && rightHash && leftHash === rightHash) || (!leftHash && !rightHash);
            const isBusy = busyGroupId === group.id || busyGroupId === '__all__';

            return (
              <div
                key={group.id}
                className="bg-zinc-950/70 border border-zinc-800 rounded-xl overflow-hidden shadow-lg"
              >
                {/* Group Header */}
                <div className="px-4 py-3 bg-zinc-900/70 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white text-sm truncate">
                        {leftNote.title || 'Untitled Note'}
                      </span>
                      <span className="text-[11px] bg-zinc-800 text-zinc-300 px-2 py-0.5 rounded font-mono">
                        {group.notes.length} copies
                      </span>
                      {group.reasons.map(r => (
                        <span
                          key={r}
                          className={`text-[10px] px-2 py-0.5 rounded border font-medium ${
                            r.includes('SHA-256')
                              ? 'bg-cyan-500/15 border-cyan-500/30 text-cyan-300'
                              : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                          }`}
                        >
                          {r}
                        </span>
                      ))}
                    </div>
                    {group.contentHash && (
                      <div className="text-[10px] text-zinc-500 font-mono truncate">
                        SHA-256: {group.contentHash.slice(0, 16)}...
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleKeepNewest(group)}
                      disabled={isBusy}
                      className="px-3 py-1.5 bg-zinc-800 hover:bg-red-500/20 hover:text-red-300 border border-zinc-700 hover:border-red-500/40 text-zinc-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
                    >
                      <Trash2 size={13} /> Keep Newest & Move Older to Trash
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMergeGroup(group)}
                      disabled={isBusy}
                      className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
                    >
                      <GitMerge size={13} /> Merge Content
                    </button>
                  </div>
                </div>

                {/* Comparison selector if >2 copies */}
                {candidateRights.length > 1 && (
                  <div className="px-4 py-2 bg-zinc-900/40 border-b border-zinc-800/80 flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="text-zinc-400">Compare newest against:</span>
                    {candidateRights.map((cand, idx) => (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() =>
                          setSelectedRightByGroup(prev => ({ ...prev, [group.id]: cand.id }))
                        }
                        className={`px-2 py-0.5 rounded border transition ${
                          rightNote?.id === cand.id
                            ? 'bg-cyan-600/20 border-cyan-500 text-cyan-300'
                            : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-white'
                        }`}
                      >
                        Copy #{idx + 2} · {cand.notebook || 'All Notes'}
                      </button>
                    ))}
                  </div>
                )}

                {/* Side-by-Side Preview */}
                {rightNote && (
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-zinc-800">
                    {[
                      { note: leftNote, role: 'Newest (Keep)', hash: leftHash, isPrimary: true },
                      { note: rightNote, role: 'Older Duplicate', hash: rightHash, isPrimary: false },
                    ].map(side => (
                      <div key={side.note.id} className="p-3.5 space-y-2.5 flex flex-col min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                  side.isPrimary
                                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                    : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                }`}
                              >
                                {side.role}
                              </span>
                              <span className="text-xs font-semibold text-white truncate">
                                {side.note.title}
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-400 mt-1 flex flex-wrap items-center gap-2">
                              <span className="font-mono text-cyan-400 truncate">{side.note.notebook || 'All Notes'}</span>
                              <span>·</span>
                              <span className="tabular-nums">
                                {new Date(side.note.updatedAt).toLocaleString()}
                              </span>
                              <span>·</span>
                              <span className="font-mono tabular-nums">{wordCount(side.note.content)}w</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                onSelectNote(side.note.id);
                                onCloseModal();
                              }}
                              className="p-1.5 hover:bg-zinc-800 rounded text-zinc-400 hover:text-cyan-400"
                              title="Open Note in Editor"
                            >
                              <ArrowUpRight size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => void onTrashNotesBatch([side.note.id])}
                              disabled={isBusy}
                              className="p-1.5 hover:bg-red-500/15 rounded text-zinc-400 hover:text-red-400"
                              title="Move This Copy to Trash"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[10px] text-zinc-500 font-mono">
                          <span>Hash: {side.hash ? side.hash.slice(0, 12) : '(empty)'}</span>
                          {!side.isPrimary && (
                            <span className={`flex items-center gap-1 ${pairIdentical ? 'text-cyan-400' : 'text-amber-300'}`}>
                              <FileDiff size={11} />
                              {pairIdentical ? 'Identical body' : 'Body differs'}
                            </span>
                          )}
                        </div>

                        <pre className="flex-1 max-h-48 overflow-y-auto bg-zinc-900/90 border border-zinc-800 rounded-lg p-2.5 text-[11px] font-mono text-zinc-300 whitespace-pre-wrap break-words leading-relaxed">
                          {side.note.content.trim() || '(Empty note)'}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
