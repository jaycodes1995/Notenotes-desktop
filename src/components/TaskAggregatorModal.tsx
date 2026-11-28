import React from 'react';
import { X, CheckSquare, Square } from 'lucide-react';
import { TaskItem } from '../types/note';

interface TaskAggregatorModalProps {
  isOpen: boolean;
  onClose: () => void;
  tasks: TaskItem[];
  onToggleTask: (noteId: string, lineIndex: number) => void;
}

export const TaskAggregatorModal: React.FC<TaskAggregatorModalProps> = ({
  isOpen,
  onClose,
  tasks,
  onToggleTask,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-2xl max-h-[80vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white">
            <CheckSquare size={18} className="text-cyan-400" />
            <span>Global Tasks Aggregator</span>
            <span className="text-xs bg-zinc-800 px-2 py-0.5 rounded-full text-zinc-400 font-normal">
              {tasks.filter(t => !t.completed).length} pending
            </span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {tasks.length === 0 ? (
            <div className="text-center py-12 text-zinc-500 text-xs">No checklist tasks found in your vault</div>
          ) : (
            tasks.map(task => (
              <div
                key={task.id}
                onClick={() => onToggleTask(task.noteId, task.lineIndex)}
                className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition ${task.completed ? 'bg-zinc-950/40 border-zinc-800/50 text-zinc-500 line-through' : 'bg-zinc-900/80 border-zinc-700/60 text-zinc-200 hover:border-cyan-500'}`}
              >
                <button className="mt-0.5 text-cyan-400 shrink-0">
                  {task.completed ? <CheckSquare size={16} /> : <Square size={16} />}
                </button>
                <div className="flex-1 text-xs">
                  <div>{task.text}</div>
                  <div className="text-[10px] text-zinc-500 mt-1">In note: <span className="text-cyan-400 font-medium">{task.noteTitle}</span></div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
