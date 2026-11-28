import React, { useState } from 'react';
import {
  X,
  FolderInput,
  Upload,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  FileArchive,
  FolderOpen,
  Sparkles,
} from 'lucide-react';
import { SyncProgress } from '../types/note';
import { ImportSourceApp, MultiAppImportResult } from '../services/import/multiAppImporter';

interface ImportAppsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportFiles: (
    files: FileList | File[],
    sourceApp: ImportSourceApp,
    rootNotebook?: string
  ) => Promise<MultiAppImportResult>;
  isSyncing: boolean;
  syncProgress: SyncProgress;
}

const APP_PRESETS: {
  id: ImportSourceApp;
  name: string;
  formats: string;
  hint: string;
}[] = [
  { id: 'auto', name: 'Auto-Detect Any App', formats: '.jex, .enex, .zip, .json, .md, .html, Vault Folder', hint: 'Automatically detects Joplin, Obsidian, Notion, Evernote, Keep, Simplenote, Standard Notes, Roam, Logseq, Bear & HTML.' },
  { id: 'obsidian', name: 'Obsidian', formats: 'Vault Folder or .zip', hint: 'Imports entire nested vault directories, YAML frontmatter, #tags, and [[WikiLinks]] while skipping .obsidian settings.' },
  { id: 'joplin', name: 'Joplin', formats: '.jex, Raw Folder, or .zip', hint: 'Parses Joplin .jex archives & raw directories with nested notebooks, tags, To-dos, due dates, author, and source URLs.' },
  { id: 'notion', name: 'Notion', formats: 'Markdown/CSV .zip or HTML .zip', hint: 'Cleans Notion 32-char UUIDs from page/folder names and converts nested subpages into nested notebooks.' },
  { id: 'evernote', name: 'Evernote', formats: '.enex XML export', hint: 'Converts ENML HTML notes, checklists, tags, author metadata, and timestamps into clean Markdown.' },
  { id: 'keep', name: 'Google Keep', formats: 'Takeout .zip, .json, or .html', hint: 'Converts Keep checklists, labels, pinned state, archived, and trashed notes.' },
  { id: 'simplenote', name: 'Simplenote', formats: 'notes.json or .zip', hint: 'Imports active and trashed notes with tags, pinned status, and timestamps.' },
  { id: 'standardnotes', name: 'Standard Notes', formats: 'Decrypted Backup .json or .zip', hint: 'Maps Standard Notes Tag references to notes and preserves pinned/archived state.' },
  { id: 'roam', name: 'Roam Research', formats: 'Graph .json or .zip', hint: 'Converts nested Roam block trees into indented Markdown outlines and extracts #tags.' },
  { id: 'logseq', name: 'Logseq', formats: 'Graph Folder (pages/ & journals/)', hint: 'Imports Logseq pages and journals folders into structured notebooks.' },
  { id: 'bear', name: 'Bear', formats: '.bear2bk, .zip, or .md files', hint: 'Preserves Bear nested #tag/subtag hierarchy as nested notebooks.' },
  { id: 'html_txt', name: 'Apple Notes / OneNote / HTML', formats: '.html, .htm, .txt, .md, .zip', hint: 'Converts exported HTML or plain text notes from Apple Notes, OneNote, Typora, and web clippers into Markdown.' },
];

export const ImportAppsModal: React.FC<ImportAppsModalProps> = ({
  isOpen,
  onClose,
  onImportFiles,
  isSyncing,
  syncProgress,
}) => {
  const [selectedApp, setSelectedApp] = useState<ImportSourceApp>('auto');
  const [rootNotebook, setRootNotebook] = useState<string>('');
  const [result, setResult] = useState<MultiAppImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  if (!isOpen) return null;

  const activePreset = APP_PRESETS.find(a => a.id === selectedApp) || APP_PRESETS[0];

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setError(null);
    setResult(null);
    try {
      const res = await onImportFiles(files, selectedApp, rootNotebook.trim() || undefined);
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import notes from selected files.');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white text-sm">
            <FolderInput size={18} className="text-cyan-400" />
            <span>Import from Obsidian, Joplin & Other Note Apps</span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs text-zinc-300">
          {/* App Selector Grid */}
          <div className="space-y-2">
            <div className="font-semibold text-white flex items-center gap-1.5">
              <Sparkles size={14} className="text-cyan-400" />
              <span>1. Choose Source Application (or Auto-Detect)</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
              {APP_PRESETS.map(app => {
                const active = selectedApp === app.id;
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => setSelectedApp(app.id)}
                    className={`p-2.5 rounded-lg border text-left transition ${
                      active
                        ? 'bg-cyan-600/20 border-cyan-500 text-white'
                        : 'bg-zinc-950/60 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    <div className="font-semibold text-xs truncate">{app.name}</div>
                    <div className="text-[10px] text-zinc-400 truncate mt-0.5">{app.formats}</div>
                  </button>
                );
              })}
            </div>
            <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3 text-[11px] text-zinc-400">
              <strong className="text-cyan-400">{activePreset.name}:</strong> {activePreset.hint}
            </div>
          </div>

          {/* Optional Target Root Notebook */}
          <div className="space-y-1.5">
            <label className="font-semibold text-white block">
              2. Target Parent Notebook <span className="text-zinc-500 font-normal">(optional — leave blank to keep original folder names)</span>
            </label>
            <input
              type="text"
              value={rootNotebook}
              onChange={e => setRootNotebook(e.target.value)}
              placeholder="e.g. Imports/Obsidian or Archive"
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          {/* Dropzone + File / Vault Folder Pickers */}
          <div
            onDragOver={e => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={e => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files?.length) {
                void handleFiles(e.dataTransfer.files);
              }
            }}
            className={`border-2 border-dashed rounded-xl p-6 text-center space-y-4 transition ${
              isDragging
                ? 'border-cyan-400 bg-cyan-500/10'
                : 'border-zinc-700 bg-zinc-950/50 hover:border-zinc-600'
            }`}
          >
            <div className="flex flex-col items-center gap-1.5">
              <Upload size={26} className="text-cyan-400" />
              <div className="font-semibold text-white text-sm">
                Drop export archives or select a Vault / Export Folder
              </div>
              <p className="text-zinc-400 text-[11px] max-w-md">
                Supports <span className="font-mono text-zinc-300">.jex</span>, <span className="font-mono text-zinc-300">.enex</span>,{' '}
                <span className="font-mono text-zinc-300">.zip</span>, <span className="font-mono text-zinc-300">.json</span>,{' '}
                <span className="font-mono text-zinc-300">.bear2bk</span>, <span className="font-mono text-zinc-300">.md</span>,{' '}
                <span className="font-mono text-zinc-300">.html</span>, and full local folders.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              <label className="bg-cyan-600 hover:bg-cyan-500 text-white px-4 py-2 rounded-lg font-medium flex items-center gap-2 cursor-pointer transition">
                <FileArchive size={15} /> Choose Export File(s)
                <input
                  type="file"
                  multiple
                  accept=".jex,.enex,.zip,.json,.bear2bk,.md,.markdown,.mdown,.txt,.html,.htm"
                  onChange={e => {
                    if (e.target.files?.length) void handleFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>

              <label className="bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-4 py-2 rounded-lg font-medium flex items-center gap-2 cursor-pointer transition">
                <FolderOpen size={15} className="text-cyan-400" /> Choose Vault / Folder
                <input
                  type="file"
                  multiple
                  {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                  onChange={e => {
                    if (e.target.files?.length) void handleFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {/* Progress Bar */}
          {(syncProgress.active || isSyncing) && (
            <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-white font-medium flex items-center gap-2">
                  <RefreshCw size={13} className="animate-spin text-cyan-400" />
                  {syncProgress.message || 'Importing notes...'}
                </span>
                <span className="font-mono font-bold text-cyan-400">{syncProgress.percentage}%</span>
              </div>
              <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-cyan-500 transition-all duration-150 rounded-full"
                  style={{ width: `${Math.max(0, Math.min(100, syncProgress.percentage))}%` }}
                />
              </div>
            </div>
          )}

          {/* Result / Error */}
          {result && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 p-3.5 rounded-xl space-y-1">
              <div className="flex items-center gap-2 font-semibold text-emerald-200">
                <CheckCircle2 size={16} />
                Imported {result.notes.length} note(s) across {result.folders.length} folder(s)
              </div>
              <div className="text-[11px] text-emerald-300/90">
                Detected format: <strong>{result.detectedApp}</strong>
              </div>
              {result.warnings.length > 0 && (
                <div className="text-[11px] text-amber-300 pt-1">
                  {result.warnings.slice(0, 3).join(' · ')}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="bg-red-500/10 border border-red-500/30 text-red-400 p-3.5 rounded-xl flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-zinc-800 flex items-center justify-end bg-zinc-900/80">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-lg text-xs font-medium transition"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
