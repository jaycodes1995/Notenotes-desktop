import React, { useState, useEffect } from 'react';
import {
  Search,
  Plus,
  CheckSquare,
  Cloud,
  Archive,
  Keyboard,
  FileText,
  BarChart3,
  ListTodo,
  Sliders,
  Copy,
  Info,
  FolderInput,
  Puzzle,
  Wand2,
} from 'lucide-react';
import { Note, OptionsModalTab, ShortcutMap } from '../types/note';
import { usePluginRuntime } from '../services/plugins/pluginManager';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  notes: Note[];
  shortcuts: ShortcutMap;
  onSelectNote: (id: string) => void;
  onCreateNote: (isTodo?: boolean) => void;
  onDuplicateActiveNote: () => void;
  onOpenNoteProperties: () => void;
  onOpenTaskModal: () => void;
  onOpenStatsModal: () => void;
  onOpenOptionsModal: (tab?: OptionsModalTab) => void;
  onOpenNoteMover?: () => void;
  onRunPluginEditorAction?: (actionKey: string) => void;
  onRunPluginNoteTransformer?: (transformerKey: string, mode: 'apply' | 'export') => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  notes,
  shortcuts,
  onSelectNote,
  onCreateNote,
  onDuplicateActiveNote,
  onOpenNoteProperties,
  onOpenTaskModal,
  onOpenStatsModal,
  onOpenOptionsModal,
  onOpenNoteMover,
  onRunPluginEditorAction,
  onRunPluginNoteTransformer,
}) => {
  const [query, setQuery] = useState('');
  const pluginRuntime = usePluginRuntime();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const trimmedQuery = query.trim().toLowerCase();
  const filtered = notes.filter(n => !n.trash && n.title.toLowerCase().includes(trimmedQuery));

  const actions = [
    { icon: Plus, label: 'Create New Note', shortcut: shortcuts['note.newNote'], onClick: () => onCreateNote(false) },
    { icon: ListTodo, label: 'Create New To-do Note', shortcut: shortcuts['note.newTodo'], onClick: () => onCreateNote(true) },
    ...(onOpenNoteMover
      ? [
          {
            icon: FolderInput,
            label: 'Move Note(s) to Folder…',
            shortcut: shortcuts['note.moveToFolder'],
            onClick: onOpenNoteMover,
          },
        ]
      : []),
    { icon: Copy, label: 'Duplicate Active Note', shortcut: shortcuts['note.duplicate'], onClick: onDuplicateActiveNote },
    { icon: Info, label: 'Note Properties & Revision History', shortcut: shortcuts['note.properties'], onClick: onOpenNoteProperties },
    { icon: CheckSquare, label: 'Open Global Tasks Aggregator', shortcut: shortcuts['app.globalTasks'], onClick: onOpenTaskModal },
    { icon: BarChart3, label: 'Open Vault Statistics & Info', shortcut: shortcuts['app.vaultStats'], onClick: onOpenStatsModal },
    { icon: Sliders, label: 'NoteNotes Preferences & Options', shortcut: shortcuts['app.openOptions'], onClick: () => onOpenOptionsModal('options') },
    { icon: Puzzle, label: 'Community Plugins Manager', shortcut: '', onClick: () => onOpenOptionsModal('plugins') },
    { icon: Keyboard, label: 'Hotkeys & Hotstrings', shortcut: '', onClick: () => onOpenOptionsModal('hotkeys') },
    { icon: Cloud, label: 'Sync & Backup Settings', shortcut: '', onClick: () => onOpenOptionsModal('sync') },
    { icon: Archive, label: 'Import & Export Vaults', shortcut: '', onClick: () => onOpenOptionsModal('import') },
  ].filter(a => !trimmedQuery || a.label.toLowerCase().includes(trimmedQuery));

  const pluginCommands = pluginRuntime.communityPluginsEnabled
    ? [
        ...pluginRuntime.editorActions.map(action => ({
          id: `action:${action.key}`,
          icon: Puzzle,
          label: action.label,
          shortcut: action.shortcut || '',
          onClick: () => onRunPluginEditorAction?.(action.key),
        })),
        ...pluginRuntime.noteTransformers.map(tr => ({
          id: `transformer:${tr.key}`,
          icon: Wand2,
          label: `Transform Note: ${tr.label}`,
          shortcut: '',
          onClick: () => onRunPluginNoteTransformer?.(tr.key, 'apply'),
        })),
      ].filter(item => !trimmedQuery || item.label.toLowerCase().includes(trimmedQuery))
    : [];

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-start justify-center pt-20 p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-xl overflow-hidden shadow-2xl">
        <div className="p-3 border-b border-zinc-800 flex items-center gap-3">
          <Search size={18} className="text-cyan-400" />
          <input
            type="text"
            autoFocus
            placeholder="Type a command or search notes..."
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="w-full bg-transparent text-white placeholder-zinc-500 text-sm focus:outline-none"
          />
          <span className="text-[10px] bg-zinc-800 text-zinc-400 px-2 py-0.5 rounded">ESC to close</span>
        </div>

        <div className="p-2 max-h-96 overflow-y-auto space-y-1">
          <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 py-1">Quick Actions</div>
          {actions.map(action => {
            const Icon = action.icon;
            return (
              <button
                key={action.label}
                onClick={() => {
                  action.onClick();
                  onClose();
                }}
                className="w-full flex items-center justify-between px-3 py-2 text-xs rounded-lg text-zinc-300 hover:bg-cyan-600 hover:text-white transition"
              >
                <span className="flex items-center gap-2">
                  <Icon size={15} /> {action.label}
                </span>
                {action.shortcut && (
                  <span className="text-[10px] font-mono opacity-70">{action.shortcut}</span>
                )}
              </button>
            );
          })}

          {pluginCommands.length > 0 && (
            <>
              <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 pt-3 pb-1">
                Plugin Actions
              </div>
              {pluginCommands.map(cmd => {
                const Icon = cmd.icon;
                return (
                  <button
                    key={cmd.id}
                    onClick={() => {
                      cmd.onClick();
                      onClose();
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 text-xs rounded-lg text-zinc-300 hover:bg-cyan-600 hover:text-white transition"
                  >
                    <span className="flex items-center gap-2">
                      <Icon size={15} /> {cmd.label}
                    </span>
                    {cmd.shortcut && (
                      <span className="text-[10px] font-mono opacity-70">{cmd.shortcut}</span>
                    )}
                  </button>
                );
              })}
            </>
          )}

          <div className="text-[10px] font-semibold text-zinc-500 uppercase px-2 pt-3 pb-1">Notes</div>
          {filtered.map(note => (
            <button
              key={note.id}
              onClick={() => {
                onSelectNote(note.id);
                onClose();
              }}
              className="w-full flex items-center justify-between px-3 py-2 text-xs rounded-lg text-zinc-300 hover:bg-zinc-800 transition"
            >
              <div className="flex items-center gap-2 truncate">
                <FileText size={15} className="text-cyan-500 shrink-0" />
                <span className="truncate">{note.title}</span>
              </div>
              {note.notebook && (
                <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded text-zinc-500 shrink-0">{note.notebook}</span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
