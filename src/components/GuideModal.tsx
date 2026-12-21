import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  BookOpen,
  Keyboard,
  Zap,
  Table2,
  Layers,
  ShieldCheck,
  Search,
  Plus,
  Trash2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  RotateCcw,
  ExternalLink,
  Check,
  Copy,
  Sparkles,
  KeyRound,
  HardDrive,
  CheckCircle2,
  AlertTriangle,
  Cloud,
  Archive,
} from 'lucide-react';
import {
  CustomHotstring,
  HotstringMap,
  OptionsModalTab,
  ShortcutMap,
} from '../types/note';
import {
  SHORTCUT_DEFINITIONS,
  resolveDynamicHotstringReplacement,
} from '../services/shortcuts';

type GuideSection = 'overview' | 'shortcuts' | 'hotstrings' | 'tables' | 'vaults' | 'workarounds' | 'oauth';
type TableAlign = 'left' | 'center' | 'right';

interface GuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  shortcuts: ShortcutMap;
  hotstrings: HotstringMap;
  customHotstrings: CustomHotstring[];
  activeProfileName?: string;
  activeProfileSlug?: string;
  profileCount?: number;
  onOpenOptionsModal?: (tab?: OptionsModalTab) => void;
  onOpenProfileModal?: () => void;
  onOpenQuickNote?: () => void;
}

const DEFAULT_TABLE_HEADERS = ['Feature', 'Trigger', 'Result'];
const DEFAULT_TABLE_ALIGN: TableAlign[] = ['left', 'center', 'left'];
const DEFAULT_TABLE_ROWS = [
  ['Horizontal Line', ';l;', 'Inserts --- divider'],
  ['Quick Note', ';qn;', 'Opens mini capture window'],
  ['Meeting Template', ';meet;', 'Expands dated notes layout'],
];

const BUILTIN_PLAYGROUND_SNIPPETS: Array<{ trigger: string; replacement: string; label: string }> = [
  { trigger: ';l;', replacement: '\n---\n', label: 'Horizontal Divider' },
  { trigger: ';qn;', replacement: '[Quick Note Mini Window opened!]', label: 'Quick Note Trigger' },
  {
    trigger: ';meet;',
    replacement: '## Meeting Notes\n- **Date**: {{DATE}}\n- **Attendees**: \n- **Action Items**:\n  - [ ] Follow up',
    label: 'Meeting Template',
  },
  { trigger: ';date;', replacement: '{{DATE}}', label: "Today's Date" },
  { trigger: ';time;', replacement: '{{TIME}}', label: 'Current Time' },
  { trigger: ';tbl;', replacement: '| Col 1 | Col 2 | Col 3 |\n| :--- | :--- | :--- |\n|  |  |  |', label: 'Insert 3×3 Table' },
  { trigger: ';b;', replacement: '**bold text**', label: 'Bold' },
  { trigger: ';hl;', replacement: '==highlighted==', label: 'Highlight' },
];

export const GuideModal: React.FC<GuideModalProps> = ({
  isOpen,
  onClose,
  shortcuts,
  hotstrings,
  customHotstrings,
  activeProfileName = 'Default',
  activeProfileSlug = 'default',
  profileCount = 1,
  onOpenOptionsModal,
  onOpenProfileModal,
  onOpenQuickNote,
}) => {
  const [section, setSection] = useState<GuideSection>('overview');
  const [shortcutQuery, setShortcutQuery] = useState('');
  const [shortcutCategory, setShortcutCategory] = useState<'all' | 'app' | 'note' | 'markdown'>('all');

  // Hotstring sandbox state (strictly ephemeral local UI state — never saved to vault)
  const [sandboxText, setSandboxText] = useState(
    'Try typing ;l; or ;meet; or ;qn; right here...\n'
  );
  const [lastExpanded, setLastExpanded] = useState<string | null>(null);
  const sandboxRef = useRef<HTMLTextAreaElement | null>(null);

  // Interactive table sandbox state (strictly ephemeral local UI state)
  const [tableHeaders, setTableHeaders] = useState<string[]>(DEFAULT_TABLE_HEADERS);
  const [tableAligns, setTableAligns] = useState<TableAlign[]>(DEFAULT_TABLE_ALIGN);
  const [tableRows, setTableRows] = useState<string[][]>(DEFAULT_TABLE_ROWS);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const allPlaygroundTriggers = useMemo(() => {
    const map = new Map<string, { trigger: string; replacement: string; label: string }>();
    for (const item of BUILTIN_PLAYGROUND_SNIPPETS) {
      map.set(item.trigger, item);
    }
    for (const ch of customHotstrings) {
      const trig = ch.trigger.trim();
      if (!trig) continue;
      map.set(trig, {
        trigger: trig,
        replacement: ch.replacement,
        label: ch.description || 'Custom snippet',
      });
    }
    return Array.from(map.values());
  }, [customHotstrings]);

  const handleSandboxChange = (nextVal: string) => {
    const caret = sandboxRef.current?.selectionStart ?? nextVal.length;
    const before = nextVal.slice(0, caret);
    const after = nextVal.slice(caret);

    for (const entry of allPlaygroundTriggers) {
      if (before.endsWith(entry.trigger)) {
        const expanded = resolveDynamicHotstringReplacement(entry.replacement);
        const updatedBefore = before.slice(0, before.length - entry.trigger.length) + expanded;
        setSandboxText(updatedBefore + after);
        setLastExpanded(`${entry.trigger} → ${entry.label}`);
        requestAnimationFrame(() => {
          if (sandboxRef.current) {
            const pos = updatedBefore.length;
            sandboxRef.current.setSelectionRange(pos, pos);
          }
        });
        return;
      }
    }
    setSandboxText(nextVal);
  };

  const insertPlaygroundTrigger = (trigger: string) => {
    const entry = allPlaygroundTriggers.find(t => t.trigger === trigger);
    if (!entry) return;
    const expanded = resolveDynamicHotstringReplacement(entry.replacement);
    setSandboxText(prev => {
      const sep = prev.length > 0 && !prev.endsWith('\n') ? '\n' : '';
      return `${prev}${sep}${expanded}\n`;
    });
    setLastExpanded(`${entry.trigger} → ${entry.label}`);
    sandboxRef.current?.focus();
  };

  const filteredShortcuts = useMemo(() => {
    const q = shortcutQuery.trim().toLowerCase();
    return SHORTCUT_DEFINITIONS.filter(def => {
      if (shortcutCategory !== 'all' && def.category !== shortcutCategory) return false;
      if (!q) return true;
      const boundKeys = (shortcuts[def.id] ?? def.defaultKeys ?? '').toLowerCase();
      const boundHs = (hotstrings[def.id] ?? def.defaultHotstring ?? '').toLowerCase();
      return (
        def.label.toLowerCase().includes(q) ||
        def.description.toLowerCase().includes(q) ||
        boundKeys.includes(q) ||
        boundHs.includes(q)
      );
    });
  }, [shortcutQuery, shortcutCategory, shortcuts, hotstrings]);

  const generatedTableMarkdown = useMemo(() => {
    const escapeCell = (s: string) => s.replace(/\|/g, '\\|').trim();
    const headerLine = `| ${tableHeaders.map(h => escapeCell(h) || 'Header').join(' | ')} |`;
    const alignLine = `| ${tableAligns
      .map(a => (a === 'center' ? ':---:' : a === 'right' ? '---:' : ':---'))
      .join(' | ')} |`;
    const bodyLines = tableRows.map(
      row => `| ${tableHeaders.map((_, colIdx) => escapeCell(row[colIdx] || '')).join(' | ')} |`
    );
    return [headerLine, alignLine, ...bodyLines].join('\n');
  }, [tableHeaders, tableAligns, tableRows]);

  const handleCycleAlign = (colIdx: number) => {
    setTableAligns(prev =>
      prev.map((a, idx) => {
        if (idx !== colIdx) return a;
        return a === 'left' ? 'center' : a === 'center' ? 'right' : 'left';
      })
    );
  };

  const handleAddRow = () => {
    setTableRows(prev => [...prev, tableHeaders.map(() => '')]);
  };

  const handleRemoveRow = (rowIdx: number) => {
    setTableRows(prev => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== rowIdx)));
  };

  const handleAddCol = () => {
    const nextIdx = tableHeaders.length + 1;
    setTableHeaders(prev => [...prev, `Col ${nextIdx}`]);
    setTableAligns(prev => [...prev, 'left']);
    setTableRows(prev => prev.map(r => [...r, '']));
  };

  const handleRemoveCol = (colIdx: number) => {
    if (tableHeaders.length <= 1) return;
    setTableHeaders(prev => prev.filter((_, idx) => idx !== colIdx));
    setTableAligns(prev => prev.filter((_, idx) => idx !== colIdx));
    setTableRows(prev => prev.map(r => r.filter((_, idx) => idx !== colIdx)));
  };

  const handleCopyTableMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(generatedTableMarkdown);
      setCopiedMarkdown(true);
      setTimeout(() => setCopiedMarkdown(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  if (!isOpen) return null;

  const navItems: Array<{ id: GuideSection; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <BookOpen size={14} /> },
    { id: 'shortcuts', label: 'Shortcuts', icon: <Keyboard size={14} /> },
    { id: 'hotstrings', label: 'Hotstrings', icon: <Zap size={14} /> },
    { id: 'tables', label: 'Interactive Tables', icon: <Table2 size={14} /> },
    { id: 'vaults', label: 'Multi-Vault', icon: <Layers size={14} /> },
    { id: 'workarounds', label: 'Guide & Workarounds', icon: <HardDrive size={14} /> },
    { id: 'oauth', label: 'Google Drive OAuth', icon: <KeyRound size={14} /> },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="NoteNotes Interactive Guide"
      className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[70] flex items-center justify-center p-4"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-3 bg-zinc-950/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-400 shrink-0">
              <BookOpen size={16} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-white">NoteNotes Interactive Guide</h2>
                <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                  <ShieldCheck size={11} /> Local-Only · Never Synced
                </span>
              </div>
              <p className="text-[11px] text-zinc-400 truncate">
                Excluded from cloud &amp; local sync, exempt from bulk-delete guardrails, zero Global Tasks created.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white transition shrink-0"
            aria-label="Close guide"
          >
            <X size={18} />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 py-2.5 border-b border-zinc-800 bg-zinc-950/30 flex flex-wrap items-center gap-1.5">
          {navItems.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 transition whitespace-nowrap ${
                section === item.id
                  ? 'bg-cyan-500 text-zinc-950 font-semibold shadow-sm'
                  : 'text-zinc-400 hover:text-white hover:bg-zinc-800/70 font-medium'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs text-zinc-300">
          {section === 'overview' && (
            <div className="space-y-4">
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Sparkles size={15} className="text-cyan-400" />
                  <span>Welcome to your built-in walkthrough</span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  This interactive guide lives directly inside the app UI and never writes notes to your vault.
                  Because it is strictly local-only, it is automatically excluded from Google Drive, Dropbox,
                  WebDAV, S3, and Local Folder sync, exempt from bulk-delete guardrails (just like Trash),
                  and never seeds checklist items into Global Tasks.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setSection('shortcuts')}
                  className="text-left bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 hover:border-cyan-500/40 rounded-xl p-4 transition space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Keyboard size={15} className="text-cyan-400" />
                    <span>Keyboard Shortcuts</span>
                  </div>
                  <p className="text-zinc-400 leading-relaxed">
                    Browse every active hotkey bound for navigation, note management, and Markdown formatting.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection('hotstrings')}
                  className="text-left bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 hover:border-amber-500/40 rounded-xl p-4 transition space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Zap size={15} className="text-amber-400" />
                    <span>Hotstrings Sandbox</span>
                  </div>
                  <p className="text-zinc-400 leading-relaxed">
                    Test-drive <code className="text-cyan-300">;l;</code>, <code className="text-cyan-300">;qn;</code>,{' '}
                    <code className="text-cyan-300">;meet;</code>, and dynamic templates right inside a safe scratchpad.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection('tables')}
                  className="text-left bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 hover:border-emerald-500/40 rounded-xl p-4 transition space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Table2 size={15} className="text-emerald-400" />
                    <span>Interactive Markdown Tables</span>
                  </div>
                  <p className="text-zinc-400 leading-relaxed">
                    Practice adding rows/columns, changing alignment, editing cells live, and pasting from spreadsheets.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection('vaults')}
                  className="text-left bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 hover:border-purple-500/40 rounded-xl p-4 transition space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Layers size={15} className="text-purple-400" />
                    <span>Multi-Vault Isolation</span>
                  </div>
                  <p className="text-zinc-400 leading-relaxed">
                    Learn how Work, Personal, and custom vaults stay completely isolated in storage and cloud sync.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection('workarounds')}
                  className="text-left bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 hover:border-emerald-500/40 rounded-xl p-4 transition space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <HardDrive size={15} className="text-emerald-400" />
                    <span>Guide &amp; Workarounds ($0/mo)</span>
                  </div>
                  <p className="text-zinc-400 leading-relaxed">
                    Avoid the 1-hour Google re-auth loop across Electron &amp; Tauri v2 using Google Drive for Desktop,
                    Dropbox PKCE, or a matching BYO OAuth pair.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSection('oauth')}
                  className="text-left bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 hover:border-sky-500/40 rounded-xl p-4 transition space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <KeyRound size={15} className="text-sky-400" />
                    <span>Google Drive OAuth Setup (Optional)</span>
                  </div>
                  <p className="text-zinc-400 leading-relaxed">
                    Step-by-step guide to creating your own free Google Cloud Desktop OAuth Client ID &amp; Secret pair
                    for permanent silent auto-refresh.
                  </p>
                </button>
              </div>
            </div>
          )}

          {section === 'shortcuts' && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 bg-zinc-950/80 border border-zinc-800 rounded-lg px-2.5 py-1.5 flex-1 min-w-[200px]">
                  <Search size={13} className="text-zinc-500 shrink-0" />
                  <input
                    type="text"
                    placeholder="Filter shortcuts (e.g. Quick Note, Ctrl+K, ;l;)..."
                    value={shortcutQuery}
                    onChange={e => setShortcutQuery(e.target.value)}
                    className="bg-transparent w-full text-xs text-white placeholder:text-zinc-500 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1 bg-zinc-950/70 border border-zinc-800 rounded-lg p-0.5">
                  {(['all', 'app', 'note', 'markdown'] as const).map(cat => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setShortcutCategory(cat)}
                      className={`px-2.5 py-1 rounded-md capitalize text-[11px] transition ${
                        shortcutCategory === cat
                          ? 'bg-zinc-800 text-white font-semibold'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
                {onOpenOptionsModal && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenOptionsModal('hotkeys');
                    }}
                    className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-[11px] font-medium flex items-center gap-1.5 transition"
                  >
                    <ExternalLink size={12} /> Customize
                  </button>
                )}
              </div>

              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl overflow-hidden divide-y divide-zinc-800/70">
                {filteredShortcuts.length === 0 ? (
                  <div className="p-6 text-center text-zinc-500">No shortcuts match your search.</div>
                ) : (
                  filteredShortcuts.map(def => {
                    const keys = shortcuts[def.id] ?? def.defaultKeys;
                    const hs = hotstrings[def.id] ?? def.defaultHotstring;
                    return (
                      <div
                        key={def.id}
                        className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 hover:bg-zinc-900/60"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-zinc-100">{def.label}</div>
                          <div className="text-[11px] text-zinc-500">{def.description}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {hs && (
                            <kbd className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 font-mono text-[11px]">
                              {hs}
                            </kbd>
                          )}
                          {keys && (
                            <kbd className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-zinc-200 font-mono text-[11px]">
                              {keys}
                            </kbd>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {section === 'hotstrings' && (
            <div className="space-y-4">
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="font-semibold text-white text-sm flex items-center gap-2">
                  <Zap size={15} className="text-amber-400" />
                  <span>Try Hotstrings Live (Safe Local Scratchpad)</span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  In any note or Quick Note window, type a semicolon trigger like{' '}
                  <code className="text-amber-300">;l;</code>, <code className="text-amber-300">;qn;</code>, or{' '}
                  <code className="text-amber-300">;meet;</code> and it expands instantly. Nothing typed in this
                  scratchpad is saved to your vault or Global Tasks.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {[';l;', ';qn;', ';meet;', ';date;', ';time;', ';tbl;'].map(trig => (
                  <button
                    key={trig}
                    type="button"
                    onClick={() => insertPlaygroundTrigger(trig)}
                    className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-amber-300 font-mono text-[11px] transition"
                  >
                    Try {trig}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setSandboxText('');
                    setLastExpanded(null);
                    sandboxRef.current?.focus();
                  }}
                  className="ml-auto px-2.5 py-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 flex items-center gap-1 text-[11px] transition"
                >
                  <RotateCcw size={12} /> Clear
                </button>
              </div>

              <div className="space-y-1.5">
                <textarea
                  ref={sandboxRef}
                  rows={6}
                  value={sandboxText}
                  onChange={e => handleSandboxChange(e.target.value)}
                  placeholder="Type ;l;  ;qn;  or  ;meet;  here..."
                  className="w-full bg-zinc-950 border border-zinc-700 focus:border-cyan-500 rounded-xl p-3 font-mono text-xs text-zinc-100 focus:outline-none resize-y"
                />
                {lastExpanded && (
                  <div className="text-[11px] text-emerald-400 flex items-center gap-1.5">
                    <Check size={12} /> Expanded: <code className="font-mono">{lastExpanded}</code>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3.5 space-y-1">
                  <kbd className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 font-mono text-[11px]">
                    ;l;
                  </kbd>
                  <div className="font-semibold text-white pt-1">Horizontal Divider</div>
                  <p className="text-zinc-400 text-[11px] leading-relaxed">
                    Inserts a clean <code className="text-zinc-200">---</code> section break (or press{' '}
                    <code className="text-zinc-200">{shortcuts['md.hr'] || 'Ctrl+Shift+-'}</code>).
                  </p>
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3.5 space-y-1">
                  <kbd className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 font-mono text-[11px]">
                    ;qn;
                  </kbd>
                  <div className="font-semibold text-white pt-1">Quick Note Window</div>
                  <p className="text-zinc-400 text-[11px] leading-relaxed">
                    Launches the floating Quick Note capture window (global shortcut{' '}
                    <code className="text-zinc-200">{shortcuts['app.openQuickNote'] || 'Alt+Q'}</code>).
                  </p>
                  {onOpenQuickNote && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenQuickNote();
                      }}
                      className="text-cyan-400 hover:text-cyan-300 text-[11px] font-medium pt-1 inline-flex items-center gap-1"
                    >
                      Open Quick Note →
                    </button>
                  )}
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3.5 space-y-1">
                  <kbd className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 font-mono text-[11px]">
                    ;meet;
                  </kbd>
                  <div className="font-semibold text-white pt-1">Meeting Template</div>
                  <p className="text-zinc-400 text-[11px] leading-relaxed">
                    Expands into dated Meeting Notes with Attendees &amp; Action Items. Supports{' '}
                    <code className="text-zinc-200">{'{{DATE}}'}</code> and <code className="text-zinc-200">{'{{TIME}}'}</code>.
                  </p>
                </div>
              </div>
            </div>
          )}

          {section === 'tables' && (
            <div className="space-y-4">
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="font-semibold text-white text-sm flex items-center gap-2">
                  <Table2 size={15} className="text-emerald-400" />
                  <span>Interactive Markdown Tables</span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  In the editor, press <code className="text-zinc-200">{shortcuts['md.table'] || 'Ctrl+Alt+T'}</code> or
                  type <code className="text-amber-300">;tbl;</code> to insert a live table widget. You can also paste
                  directly from Excel or Google Sheets and NoteNotes converts the HTML table into clean Markdown automatically.
                </p>
              </div>

              {/* Interactive Sandbox Controls */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddRow}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-[11px] font-medium flex items-center gap-1 transition"
                >
                  <Plus size={12} /> Row
                </button>
                <button
                  type="button"
                  onClick={handleAddCol}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-[11px] font-medium flex items-center gap-1 transition"
                >
                  <Plus size={12} /> Col
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTableHeaders(DEFAULT_TABLE_HEADERS);
                    setTableAligns(DEFAULT_TABLE_ALIGN);
                    setTableRows(DEFAULT_TABLE_ROWS);
                  }}
                  className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 text-[11px] flex items-center gap-1 transition"
                >
                  <RotateCcw size={12} /> Reset
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyTableMarkdown()}
                  className="ml-auto px-2.5 py-1.5 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 text-cyan-200 text-[11px] font-medium flex items-center gap-1.5 transition"
                >
                  {copiedMarkdown ? <Check size={12} /> : <Copy size={12} />}
                  {copiedMarkdown ? 'Copied Markdown' : 'Copy Markdown'}
                </button>
              </div>

              <div className="overflow-x-auto bg-zinc-950/70 border border-zinc-800 rounded-xl">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-zinc-900/80 border-b border-zinc-800">
                      {tableHeaders.map((header, colIdx) => {
                        const align = tableAligns[colIdx] || 'left';
                        return (
                          <th key={colIdx} className="p-2 border-r border-zinc-800 last:border-r-0 min-w-[140px]">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={header}
                                onChange={e =>
                                  setTableHeaders(prev =>
                                    prev.map((h, i) => (i === colIdx ? e.target.value : h))
                                  )
                                }
                                style={{ textAlign: align }}
                                className="flex-1 min-w-0 bg-zinc-950/70 border border-zinc-700/70 rounded px-2 py-1 text-white font-semibold text-xs focus:outline-none focus:border-cyan-500"
                              />
                              <button
                                type="button"
                                onClick={() => handleCycleAlign(colIdx)}
                                title={`Cycle alignment (current: ${align})`}
                                className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-cyan-300 shrink-0"
                              >
                                {align === 'center' ? (
                                  <AlignCenter size={12} />
                                ) : align === 'right' ? (
                                  <AlignRight size={12} />
                                ) : (
                                  <AlignLeft size={12} />
                                )}
                              </button>
                              {tableHeaders.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveCol(colIdx)}
                                  title="Remove column"
                                  className="p-1 rounded hover:bg-red-500/15 text-zinc-500 hover:text-red-400 shrink-0"
                                >
                                  <Trash2 size={11} />
                                </button>
                              )}
                            </div>
                          </th>
                        );
                      })}
                      <th className="w-9" aria-label="Row actions" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {tableRows.map((row, rowIdx) => (
                      <tr key={rowIdx}>
                        {tableHeaders.map((_, colIdx) => {
                          const align = tableAligns[colIdx] || 'left';
                          return (
                            <td key={colIdx} className="p-1.5 border-r border-zinc-800/70 last:border-r-0">
                              <input
                                type="text"
                                value={row[colIdx] || ''}
                                onChange={e =>
                                  setTableRows(prev =>
                                    prev.map((r, ri) =>
                                      ri === rowIdx
                                        ? r.map((c, ci) => (ci === colIdx ? e.target.value : c))
                                        : r
                                    )
                                  )
                                }
                                style={{ textAlign: align }}
                                placeholder="..."
                                className="w-full bg-transparent hover:bg-zinc-900/60 focus:bg-zinc-900 border border-transparent focus:border-cyan-500/60 rounded px-2 py-1 text-zinc-200 focus:outline-none"
                              />
                            </td>
                          );
                        })}
                        <td className="p-1 text-center">
                          {tableRows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveRow(rowIdx)}
                              title="Remove row"
                              className="p-1 rounded hover:bg-red-500/15 text-zinc-500 hover:text-red-400"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-medium text-zinc-400">Generated Markdown Output</div>
                <pre className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 font-mono text-[11px] text-cyan-200 overflow-x-auto whitespace-pre">
                  {generatedTableMarkdown}
                </pre>
              </div>
            </div>
          )}

          {section === 'vaults' && (
            <div className="space-y-4">
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-white text-sm flex items-center gap-2">
                    <Layers size={15} className="text-purple-400" />
                    <span>Multi-Vault Isolation</span>
                  </div>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-300">
                    Active: {activeProfileName} ({profileCount} vault{profileCount === 1 ? '' : 's'})
                  </span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  Every vault profile in NoteNotes is completely sandboxed—notes, folders, open tabs, themes,
                  Quick Note drafts, and cloud sync folders never mix across profiles.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-semibold text-white">Separate Local Databases</div>
                  <p className="text-zinc-400 text-[11px] leading-relaxed">
                    Default vault stores data in <code className="text-cyan-300">notenotes-db</code>. Additional
                    profiles get isolated IndexedDB storage (<code className="text-cyan-300">notenotes-db-&lt;profileId&gt;</code>).
                  </p>
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-semibold text-white">Isolated Cloud Sync Paths</div>
                  <p className="text-zinc-400 text-[11px] leading-relaxed">
                    Each profile syncs to its own remote subfolder, e.g.{' '}
                    <code className="text-cyan-300">NoteNotes_Backup/{activeProfileSlug}/</code> across Google Drive,
                    Dropbox, WebDAV, S3, and Local Folder targets.
                  </p>
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-semibold text-white">Per-Vault Tabs, Theme &amp; Drafts</div>
                  <p className="text-zinc-400 text-[11px] leading-relaxed">
                    Switching profiles remembers your open tabs, theme preset, typography, and Quick Note draft
                    separately for each vault.
                  </p>
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-semibold text-white">Optional PIN / Passphrase Lock</div>
                  <p className="text-zinc-400 text-[11px] leading-relaxed">
                    Protect sensitive vaults with a PIN or passphrase prompt before switching into them.
                  </p>
                </div>
              </div>

              {onOpenProfileModal && (
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenProfileModal();
                    }}
                    className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                  >
                    <Layers size={13} /> Manage Vault Profiles
                  </button>
                </div>
              )}
            </div>
          )}

          {section === 'workarounds' && (
            <div className="space-y-4">
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-white text-sm flex items-center gap-2">
                    <HardDrive size={15} className="text-emerald-400" />
                    <span>Avoid the 1-Hour Google Re-Auth Loop ($0/mo Workarounds)</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-medium">
                    NoteNotes Electron &amp; RUST / Tauri v2
                  </span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  Google&apos;s standard Firebase browser sign-in issues an access token that expires after roughly 1 hour
                  so zero-backend desktop apps never store a central server secret. Both{' '}
                  <strong className="text-zinc-200">NoteNotes (Electron)</strong> and{' '}
                  <strong className="text-zinc-200">NoteNotes (RUST / Tauri v2)</strong> support completely free,
                  $0/month workflows that bypass repeated hourly sign-in prompts.
                </p>
              </div>

              {/* 1. Google Drive for Desktop Local-Folder Workaround */}
              <div className="bg-zinc-950/60 border border-emerald-500/30 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-white flex items-center gap-2">
                    <HardDrive size={15} className="text-emerald-400" />
                    <span>1. Google Drive for Desktop (Local-Folder Workaround)</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-medium">
                    Zero Cloud Console Setup · Recommended
                  </span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  Mount Google Drive as a real local folder or drive letter using{' '}
                  <strong className="text-zinc-200">Google Drive for Desktop</strong>, then sync NoteNotes to that
                  mounted path. Because the OS Drive client handles cloud uploads in the background, syncing runs
                  completely outside the 1-hour browser/Firebase token lifecycle.
                </p>

                <ol className="space-y-2 text-[11px] text-zinc-300">
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Install and sign into <strong className="text-white">Google Drive for Desktop</strong> so your
                      Drive appears locally (for example{' '}
                      <code className="text-cyan-300">G:\My Drive</code> on Windows or{' '}
                      <code className="text-cyan-300">~/Library/CloudStorage/GoogleDrive-…/My Drive</code> on macOS).
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Open <strong className="text-white">Options &rarr; Sync &amp; Backup</strong>, choose{' '}
                      <strong className="text-cyan-300">Local Folder</strong> as your sync provider (or export portable{' '}
                      <code className="text-cyan-300">.zip</code> snapshots from{' '}
                      <strong className="text-white">Import &amp; Export</strong>), and point it inside your mounted
                      Drive&apos;s isolated profile path:{' '}
                      <code className="text-cyan-300">NoteNotes_Backup/{activeProfileSlug}/</code>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Keep your vaults isolated per profile slug so Work, Personal, and custom vaults never collide in
                      the same mounted folder.
                    </span>
                  </li>
                </ol>

                <div className="bg-zinc-900/80 border border-zinc-800 rounded-lg p-3 space-y-1.5">
                  <div className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 size={13} /> Quick Verification Check
                  </div>
                  <ul className="text-[11px] text-zinc-400 space-y-1 list-disc list-inside">
                    <li>
                      Edit or create a test note and trigger a <strong className="text-zinc-200">Push</strong> (or{' '}
                      <code className="text-zinc-300">.zip</code> snapshot export).
                    </li>
                    <li>
                      Confirm the <code className="text-zinc-300">.md</code> file lands inside your mounted{' '}
                      <code className="text-cyan-300">NoteNotes_Backup/{activeProfileSlug}/</code> folder and shows
                      Google Drive for Desktop&apos;s synced check icon.
                    </li>
                    <li>
                      Wait past an hour or restart NoteNotes and push again—verify no 1-hour re-login prompt appears.
                    </li>
                  </ul>
                </div>
              </div>

              {/* 2. Dropbox PKCE Option */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-white flex items-center gap-2">
                    <Cloud size={15} className="text-sky-400" />
                    <span>2. Dropbox PKCE Option (Zero Backend, No 1-Hour Timer)</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-sky-500/10 border border-sky-500/30 text-sky-300 font-medium">
                    Offline Refresh Token
                  </span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  Prefer direct cloud API sync without installing an OS drive client? <strong className="text-zinc-200">Dropbox OAuth 2.0 PKCE</strong>{' '}
                  issues offline refresh tokens directly to the desktop app with <strong className="text-zinc-200">zero hosted backend</strong>{' '}
                  and <strong className="text-zinc-200">no 1-hour re-auth timer</strong> once wired in the build—keeping
                  each vault isolated under <code className="text-cyan-300">NoteNotes_Backup/{activeProfileSlug}/</code>.
                </p>
              </div>

              {/* 3. BYO Google Cloud Desktop OAuth Pair */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-white flex items-center gap-2">
                    <KeyRound size={15} className="text-cyan-400" />
                    <span>3. BYO Google Cloud Desktop OAuth Pair (Power Users Only)</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-300 font-medium">
                    Optional Direct API Refresh
                  </span>
                </div>
                <ol className="space-y-1.5 text-[11px] text-zinc-400 list-decimal list-inside leading-relaxed">
                  <li>
                    Open Google Cloud Console and <strong className="text-zinc-200">create a new Google Cloud project</strong>.
                  </li>
                  <li>
                    Go to <strong className="text-zinc-200">APIs &amp; Services &rarr; Library</strong> and enable{' '}
                    <strong className="text-cyan-300">Google Drive API</strong>.
                  </li>
                  <li>
                    Configure <strong className="text-zinc-200">OAuth consent screen</strong> (<strong className="text-zinc-200">External</strong>) and add your Gmail address under{' '}
                    <strong className="text-zinc-200">Test users</strong> while unverified.
                  </li>
                  <li>
                    Go to <strong className="text-zinc-200">Credentials &rarr; + Create credentials &rarr; OAuth client ID &rarr; Desktop app</strong>.
                  </li>
                  <li>
                    Paste <strong className="text-zinc-200">both</strong> the matching{' '}
                    <code className="text-cyan-300">Client ID</code> and{' '}
                    <code className="text-cyan-300">Client Secret</code> from that{' '}
                    <strong className="text-zinc-200">same project</strong> (or load{' '}
                    <code className="text-zinc-300">client_secret_*.json</code>) into{' '}
                    <strong className="text-zinc-200">Options &rarr; Sync &amp; Backup</strong>.
                  </li>
                </ol>

                <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 flex items-start gap-2 text-[11px] text-amber-200">
                  <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">
                    <strong className="text-amber-100">Never mix credentials across projects:</strong> Do not pair
                    NoteNotes&apos; built-in fallback <code className="text-amber-100">Client ID</code> with your own{' '}
                    <code className="text-amber-100">Client Secret</code>—both values must come from the same Desktop
                    OAuth client. <strong className="text-white">Firebase 1-click sign-in</strong> remains the default
                    zero-secret path, and clearing custom credentials only removes local / secure storage secrets and
                    offline refresh tokens.
                  </div>
                </div>
              </div>

              {/* 4. Safety & Guardrails */}
              <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="font-semibold text-white flex items-center gap-2">
                  <ShieldCheck size={15} className="text-emerald-400" />
                  <span>4. Safety &amp; Sync Guardrails</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
                  <div className="bg-zinc-900/70 border border-zinc-800 rounded-lg p-2.5 space-y-1">
                    <div className="font-semibold text-zinc-100">Push-First &amp; Snapshots</div>
                    <p className="text-zinc-400 leading-snug">
                      Local edits push cleanly to isolated <code className="text-cyan-300">NoteNotes_Backup/{activeProfileSlug}/</code>{' '}
                      folders with <code className="text-zinc-300">manifest.backup</code> snapshots and portable{' '}
                      <code className="text-zinc-300">.zip</code> exports.
                    </p>
                  </div>
                  <div className="bg-zinc-900/70 border border-zinc-800 rounded-lg p-2.5 space-y-1">
                    <div className="font-semibold text-zinc-100">Explicit Pull Confirmation</div>
                    <p className="text-zinc-400 leading-snug">
                      <strong className="text-zinc-200">Pull</strong> never overwrites or removes local notes silently—it
                      always requires explicit confirmation plus bulk-delete checks.
                    </p>
                  </div>
                  <div className="bg-zinc-900/70 border border-zinc-800 rounded-lg p-2.5 space-y-1">
                    <div className="font-semibold text-zinc-100">Local-Only Trash</div>
                    <p className="text-zinc-400 leading-snug">
                      Notes moved to <strong className="text-zinc-200">Trash</strong> stay strictly local and are never
                      uploaded or synced to cloud backups.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSection('oauth')}
                  className="px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition"
                >
                  <KeyRound size={13} /> Detailed BYO OAuth Steps
                </button>
                {onOpenOptionsModal && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenOptionsModal('import');
                      }}
                      className="px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition"
                    >
                      <Archive size={13} /> Import &amp; Export (.zip)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenOptionsModal('sync');
                      }}
                      className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                    >
                      <HardDrive size={13} /> Open Sync &amp; Backup
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {section === 'oauth' && (
            <div className="space-y-4">
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="font-semibold text-white text-sm flex items-center gap-2">
                  <KeyRound size={15} className="text-sky-400" />
                  <span>Google Drive OAuth Setup</span>
                </div>
                <p className="text-zinc-400 leading-relaxed">
                  Create your own free <strong className="text-zinc-200">Google Cloud Desktop OAuth Client ID &amp; Secret pair</strong>{' '}
                  in about two minutes if you want permanent silent offline refresh tokens.
                </p>
              </div>

              {/* Zero-setup reassurance callout */}
              <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3.5 flex items-start gap-2.5 text-emerald-200">
                <ShieldCheck size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong className="text-emerald-100">Optional upgrade:</strong> NoteNotes&apos;{' '}
                  <strong className="text-white">default 1-click Firebase Google Sign-In</strong> already works out of the
                  box with zero setup. A custom Desktop OAuth pair is only needed for direct offline refresh without the
                  1-hour session prompt—or use{' '}
                  <button
                    type="button"
                    onClick={() => setSection('workarounds')}
                    className="text-cyan-300 hover:text-cyan-200 underline font-medium"
                  >
                    Google Drive for Desktop / Local Folder sync
                  </button>{' '}
                  for $0 Cloud Console setup.
                </div>
              </div>

              {/* 4 Beginner-Friendly Steps */}
              <ol className="space-y-3">
                <li className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <div className="space-y-1">
                    <div className="font-semibold text-white">Create a New Project &amp; Enable Google Drive API</div>
                    <p className="text-zinc-400 leading-relaxed">
                      Open Google Cloud Console, create a <strong className="text-zinc-200">new project</strong>, go to{' '}
                      <strong className="text-zinc-200">APIs &amp; Services &rarr; Library</strong>, search for{' '}
                      <strong className="text-cyan-300">Google Drive API</strong>, and click{' '}
                      <strong className="text-zinc-200">Enable</strong>.
                    </p>
                  </div>
                </li>

                <li className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <div className="space-y-1">
                    <div className="font-semibold text-white">Configure the OAuth Consent Screen</div>
                    <p className="text-zinc-400 leading-relaxed">
                      Go to <strong className="text-zinc-200">OAuth consent screen</strong>, choose{' '}
                      <strong className="text-zinc-200">External</strong>, fill in the app name &amp; email, and add
                      your Google email as a <strong className="text-zinc-200">Test user</strong> while unverified.
                    </p>
                  </div>
                </li>

                <li className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <div className="space-y-1">
                    <div className="font-semibold text-white">Create a Desktop App OAuth Client</div>
                    <p className="text-zinc-400 leading-relaxed">
                      Go to{' '}
                      <strong className="text-zinc-200">
                        Credentials &rarr; + Create credentials &rarr; OAuth client ID
                      </strong>
                      , and choose <strong className="text-cyan-300">Desktop app</strong> (NOT{' '}
                      <em className="text-amber-300">Web application</em>&mdash;so no redirect URI mismatch occurs).
                    </p>
                  </div>
                </li>

                <li className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    4
                  </span>
                  <div className="space-y-1">
                    <div className="font-semibold text-white">Paste Both Matching Keys Into NoteNotes Settings</div>
                    <p className="text-zinc-400 leading-relaxed">
                      Paste <strong className="text-zinc-200">both</strong> the generated{' '}
                      <code className="text-cyan-300">Client ID</code> and{' '}
                      <code className="text-cyan-300">Client Secret</code> from that{' '}
                      <strong className="text-zinc-200">same project</strong> (never mix the fallback Client ID with
                      your own secret) into{' '}
                      <strong className="text-zinc-200">Options &rarr; Sync &amp; Backup</strong>. Clearing custom
                      credentials only resets local/secure storage.
                    </p>
                  </div>
                </li>
              </ol>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <a
                  href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition"
                >
                  <ExternalLink size={13} /> Open Google Cloud Console
                </a>
                {onOpenOptionsModal && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenOptionsModal('sync');
                    }}
                    className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition"
                  >
                    <KeyRound size={13} /> Open Sync &amp; Backup
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
