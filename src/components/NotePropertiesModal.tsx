import React from 'react';
import {
  X,
  Info,
  Lock,
  Unlock,
  CheckSquare,
  FileText,
  History,
  RotateCcw,
  Save,
  Copy,
} from 'lucide-react';
import { Note } from '../types/note';

interface NotePropertiesModalProps {
  isOpen: boolean;
  onClose: () => void;
  note: Note | null;
  onUpdateNote: (id: string, updates: Partial<Note>) => void;
  onSaveSnapshot: (id: string) => void;
  onRestoreRevision: (id: string, rev: number) => void;
}

function toLocalDatetimeValue(ts?: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const NotePropertiesModal: React.FC<NotePropertiesModalProps> = ({
  isOpen,
  onClose,
  note,
  onUpdateNote,
  onSaveSnapshot,
  onRestoreRevision,
}) => {
  if (!isOpen || !note) return null;

  const history = note.history || [];
  const words = note.content.trim() ? note.content.trim().split(/\s+/).length : 0;

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-2xl max-h-[86vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white text-sm">
            <Info size={17} className="text-cyan-400" />
            <span>Note Properties & Revision History</span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs text-zinc-300">
          {/* Joplin Note Type & Controls */}
          <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
            <div className="font-semibold text-white">Note Options</div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => onUpdateNote(note.id, { isTodo: !note.isTodo, todoCompleted: false })}
                className={`px-3 py-1.5 rounded-lg border flex items-center gap-1.5 transition ${
                  note.isTodo
                    ? 'bg-cyan-600/20 border-cyan-500 text-cyan-300'
                    : 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500'
                }`}
              >
                {note.isTodo ? <CheckSquare size={14} /> : <FileText size={14} />}
                {note.isTodo ? 'Type: To-do Note' : 'Type: Regular Note (Click to Convert)'}
              </button>

              {note.isTodo && (
                <button
                  onClick={() => onUpdateNote(note.id, { todoCompleted: !note.todoCompleted })}
                  className={`px-3 py-1.5 rounded-lg border flex items-center gap-1.5 transition ${
                    note.todoCompleted
                      ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                      : 'bg-zinc-900 border-zinc-700 text-zinc-300'
                  }`}
                >
                  <CheckSquare size={14} />
                  {note.todoCompleted ? 'Completed' : 'Mark Completed'}
                </button>
              )}

              <button
                onClick={() => onUpdateNote(note.id, { locked: !note.locked })}
                className={`px-3 py-1.5 rounded-lg border flex items-center gap-1.5 transition ${
                  note.locked
                    ? 'bg-amber-600/20 border-amber-500 text-amber-300'
                    : 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500'
                }`}
              >
                {note.locked ? <Lock size={14} /> : <Unlock size={14} />}
                {note.locked ? 'Locked (Read-Only)' : 'Unlocked'}
              </button>

              <button
                onClick={() => navigator.clipboard.writeText(`[[${note.title}]]`)}
                className="px-3 py-1.5 rounded-lg border bg-zinc-900 border-zinc-700 text-zinc-300 hover:text-white flex items-center gap-1.5 transition"
              >
                <Copy size={13} /> Copy [[WikiLink]]
              </button>
            </div>
          </div>

          {/* Joplin Metadata Fields */}
          <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
            <div className="font-semibold text-white">Metadata</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-zinc-400">Author</label>
                <input
                  type="text"
                  placeholder="Optional author..."
                  value={note.author || ''}
                  onChange={e => onUpdateNote(note.id, { author: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div className="space-y-1">
                <label className="text-zinc-400">Source URL</label>
                <input
                  type="url"
                  placeholder="https://..."
                  value={note.sourceUrl || ''}
                  onChange={e => onUpdateNote(note.id, { sourceUrl: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              {note.isTodo && (
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-zinc-400">To-do Due Date</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="datetime-local"
                      value={toLocalDatetimeValue(note.todoDue)}
                      onChange={e =>
                        onUpdateNote(note.id, {
                          todoDue: e.target.value ? new Date(e.target.value).getTime() : null,
                        })
                      }
                      className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                    />
                    {note.todoDue && (
                      <button
                        onClick={() => onUpdateNote(note.id, { todoDue: null })}
                        className="px-2.5 py-2 bg-zinc-800 hover:bg-zinc-700 rounded-lg text-zinc-300"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-y-1.5 pt-2 border-t border-zinc-800/70 text-[11px] tabular-nums">
              <span className="text-zinc-400">Note ID</span>
              <span className="text-right font-mono text-zinc-200">{note.id}</span>
              <span className="text-zinc-400">Created</span>
              <span className="text-right font-mono text-zinc-200">
                {new Date(note.createdAt || note.updatedAt).toLocaleString()}
              </span>
              <span className="text-zinc-400">Updated</span>
              <span className="text-right font-mono text-zinc-200">
                {new Date(note.updatedAt).toLocaleString()}
              </span>
              <span className="text-zinc-400">Revision · Words</span>
              <span className="text-right font-mono text-zinc-200">
                rev {note.rev} · {words.toLocaleString()} words
              </span>
            </div>
          </div>

          {/* Note Revision History */}
          <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white flex items-center gap-1.5">
                <History size={14} className="text-cyan-400" /> Revision Snapshots ({history.length})
              </span>
              <button
                onClick={() => onSaveSnapshot(note.id)}
                className="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg flex items-center gap-1 text-[11px] font-medium transition"
              >
                <Save size={12} /> Save Snapshot
              </button>
            </div>

            {history.length === 0 ? (
              <div className="text-zinc-500 text-center py-4">
                No snapshots yet. Click "Save Snapshot" or edit substantially to record revisions.
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/80 border border-zinc-800 rounded-lg max-h-48 overflow-y-auto">
                {history.map(item => (
                  <div key={item.rev} className="flex items-center justify-between px-3 py-2 gap-3">
                    <div className="min-w-0">
                      <div className="text-white font-medium truncate">
                        Rev {item.rev}: {item.title || 'Untitled'}
                      </div>
                      <div className="text-[10px] text-zinc-500 tabular-nums">
                        {new Date(item.updatedAt).toLocaleString()} · {item.content.length} chars
                      </div>
                    </div>
                    <button
                      onClick={() => onRestoreRevision(note.id, item.rev)}
                      className="px-2.5 py-1 bg-zinc-800 hover:bg-cyan-600 text-zinc-200 hover:text-white rounded text-[11px] flex items-center gap-1 transition shrink-0"
                    >
                      <RotateCcw size={11} /> Restore
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
