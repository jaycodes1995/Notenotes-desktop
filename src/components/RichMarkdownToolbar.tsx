import React, { useState } from 'react';
import {
  Bold,
  Italic,
  Strikethrough,
  Highlighter,
  Code,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  CheckSquare,
  Quote,
  Link2,
  Image,
  Table,
  Minus,
  Sigma,
  GitBranch,
  AlertCircle,
  CalendarClock,
  ListTree,
  Superscript,
  Subscript,
  Indent,
  Outdent,
  Search,
  Keyboard,
  Brackets,
  Asterisk,
  MoreHorizontal,
  Puzzle,
  X,
} from 'lucide-react';
import { HotstringMap, ShortcutActionId, ShortcutMap } from '../types/note';
import { PluginEditorAction } from '../types/plugin';
import { RichMarkdownCommand } from '../services/markdownTools';
import {
  buildNoteImageUri,
  isSupportedImageFile,
  saveImageBlob,
  SUPPORTED_IMAGE_ACCEPT,
} from '../services/storage/imageStore';

interface RichMarkdownToolbarProps {
  shortcuts: ShortcutMap;
  hotstrings: HotstringMap;
  disabled?: boolean;
  onCommand: (
    cmd: RichMarkdownCommand,
    options?: { url?: string; label?: string; rows?: number; cols?: number }
  ) => void;
  onOpenShortcutsModal: () => void;
  showFindReplace: boolean;
  onToggleFindReplace: () => void;
  pluginActions?: PluginEditorAction[];
  onRunPluginAction?: (actionKey: string) => void;
}

export const RichMarkdownToolbar: React.FC<RichMarkdownToolbarProps> = ({
  shortcuts,
  hotstrings,
  disabled = false,
  onCommand,
  onOpenShortcutsModal,
  showFindReplace,
  onToggleFindReplace,
  pluginActions = [],
  onRunPluginAction,
}) => {
  const [popover, setPopover] = useState<'link' | 'image' | 'table' | 'more' | 'plugins' | null>(null);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('https://');
  const [tableHover, setTableHover] = useState<{ rows: number; cols: number }>({ rows: 3, cols: 3 });
  const [showCustomTable, setShowCustomTable] = useState(false);
  const [customTableCols, setCustomTableCols] = useState(4);
  const [customTableRows, setCustomTableRows] = useState(4);

  const tip = (label: string, shortcutId?: ShortcutActionId) => {
    if (!shortcutId) return label;
    const triggers = [shortcuts[shortcutId], hotstrings[shortcutId]].filter(Boolean).join(' | ');
    return triggers ? `${label} (${triggers})` : label;
  };

  const btnCls =
    'p-1.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-white disabled:opacity-35 disabled:pointer-events-none transition shrink-0';

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter(f => isSupportedImageFile(f.name, f.type));
    e.target.value = '';
    if (files.length === 0) return;

    for (const file of files) {
      const imageId = await saveImageBlob(file, {
        fileName: file.name,
        mimeType: file.type,
      });
      const alt = linkLabel.trim() || file.name.replace(/\.[^.]+$/, '') || 'image';
      onCommand('image', { label: alt, url: buildNoteImageUri(imageId) });
    }
    setPopover(null);
  };

  const runMoreCommand = (cmd: RichMarkdownCommand) => {
    onCommand(cmd);
    setPopover(null);
  };

  return (
    <div className="bg-zinc-900/70 border-b border-zinc-800 px-3 py-1 relative z-10 shrink-0 select-none">
      {/* Single clean horizontal formatting bar */}
      <div className="flex items-center flex-nowrap gap-0.5 text-xs overflow-x-auto">
        {/* Headings */}
        <button type="button" disabled={disabled} onClick={() => onCommand('h1')} className={btnCls} title={tip('Heading 1', 'md.h1')}>
          <Heading1 size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('h2')} className={btnCls} title={tip('Heading 2', 'md.h2')}>
          <Heading2 size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('h3')} className={btnCls} title={tip('Heading 3', 'md.h3')}>
          <Heading3 size={14} />
        </button>

        <div className="w-px h-4 bg-zinc-800 mx-1 shrink-0" />

        {/* Inline Rich Formatting */}
        <button type="button" disabled={disabled} onClick={() => onCommand('bold')} className={btnCls} title={tip('Bold', 'md.bold')}>
          <Bold size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('italic')} className={btnCls} title={tip('Italic', 'md.italic')}>
          <Italic size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('strikethrough')} className={btnCls} title={tip('Strikethrough', 'md.strikethrough')}>
          <Strikethrough size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('highlight')} className={btnCls} title={tip('Highlight ==mark==', 'md.highlight')}>
          <Highlighter size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('inlineCode')} className={btnCls} title={tip('Inline Code', 'md.inlineCode')}>
          <Code size={14} />
        </button>

        <div className="w-px h-4 bg-zinc-800 mx-1 shrink-0" />

        {/* Lists & Blocks */}
        <button type="button" disabled={disabled} onClick={() => onCommand('bulletList')} className={btnCls} title={tip('Bulleted List', 'md.bulletList')}>
          <List size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('orderedList')} className={btnCls} title={tip('Numbered List', 'md.orderedList')}>
          <ListOrdered size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('checkbox')} className={btnCls} title={tip('Task Checkbox', 'md.checkbox')}>
          <CheckSquare size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('blockquote')} className={btnCls} title={tip('Blockquote', 'md.blockquote')}>
          <Quote size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('codeBlock')} className={btnCls} title={tip('Code Block', 'md.codeBlock')}>
          <FileCode2 size={14} />
        </button>

        <div className="w-px h-4 bg-zinc-800 mx-1 shrink-0" />

        {/* Links, Image, Table & Overflow More Menu */}
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setLinkLabel('');
            setLinkUrl('https://');
            setPopover(popover === 'link' ? null : 'link');
          }}
          className={`${btnCls} ${popover === 'link' ? 'bg-zinc-800 text-cyan-400' : ''}`}
          title={tip('Insert Hyperlink', 'md.link')}
        >
          <Link2 size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('wikilink')} className={btnCls} title={tip('Insert [[WikiLink]]', 'md.wikilink')}>
          <Brackets size={14} />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setLinkLabel('');
            setLinkUrl('https://');
            setPopover(popover === 'image' ? null : 'image');
          }}
          className={`${btnCls} ${popover === 'image' ? 'bg-zinc-800 text-cyan-400' : ''}`}
          title={tip('Insert Image', 'md.image')}
        >
          <Image size={14} />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setTableHover({ rows: 3, cols: 3 });
            setShowCustomTable(false);
            setPopover(popover === 'table' ? null : 'table');
          }}
          className={`${btnCls} ${popover === 'table' ? 'bg-zinc-800 text-cyan-400' : ''}`}
          title={tip('Insert Table (choose dimensions)', 'md.table')}
        >
          <Table size={14} />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setPopover(popover === 'more' ? null : 'more')}
          className={`${btnCls} flex items-center gap-1 px-1.5 ${popover === 'more' ? 'bg-zinc-800 text-cyan-400' : ''}`}
          title="More formatting & blocks (type / for slash commands)"
        >
          <MoreHorizontal size={14} />
        </button>

        {pluginActions.length > 0 && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setPopover(popover === 'plugins' ? null : 'plugins')}
            className={`${btnCls} flex items-center gap-1 px-1.5 ${popover === 'plugins' ? 'bg-zinc-800 text-cyan-400' : ''}`}
            title="Community Plugin Editor Actions"
          >
            <Puzzle size={14} />
          </button>
        )}

        <div className="flex-1 min-w-[8px]" />

        {/* Find & Shortcuts */}
        <span className="hidden lg:inline text-[10px] text-zinc-500 mr-2 shrink-0">
          Type <span className="font-mono text-zinc-400">/</span> for commands
        </span>
        <button
          type="button"
          onClick={onToggleFindReplace}
          className={`${btnCls} flex items-center gap-1 px-2 ${showFindReplace ? 'bg-cyan-600/20 text-cyan-400' : ''}`}
          title={tip('Find & Replace in Note', 'note.findInNote')}
        >
          <Search size={13} />
        </button>
        <button
          type="button"
          onClick={onOpenShortcutsModal}
          className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-cyan-400 flex items-center gap-1 text-[11px] transition shrink-0"
          title={tip('Customize Preferences & Shortcuts', 'app.openOptions')}
        >
          <Keyboard size={13} />
          <span className="hidden xl:inline">Shortcuts</span>
        </button>
      </div>

      {/* Overflow Secondary Formatting Popover */}
      {popover === 'more' && (
        <div className="mt-1.5 p-2 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-wrap items-center gap-1 text-xs shadow-xl">
          <button type="button" onClick={() => runMoreCommand('callout')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <AlertCircle size={13} className="text-cyan-400" /> Callout
          </button>
          <button type="button" onClick={() => runMoreCommand('hr')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <Minus size={13} /> Divider
          </button>
          <button type="button" onClick={() => runMoreCommand('mathBlock')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <Sigma size={13} /> Math Block
          </button>
          <button type="button" onClick={() => runMoreCommand('mermaid')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <GitBranch size={13} /> Mermaid
          </button>
          <button type="button" onClick={() => runMoreCommand('footnote')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <Asterisk size={13} /> Footnote
          </button>
          <button type="button" onClick={() => runMoreCommand('toc')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <ListTree size={13} /> [TOC]
          </button>
          <button type="button" onClick={() => runMoreCommand('timestamp')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <CalendarClock size={13} /> Timestamp
          </button>
          <button type="button" onClick={() => runMoreCommand('subscript')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <Subscript size={13} /> Subscript
          </button>
          <button type="button" onClick={() => runMoreCommand('superscript')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <Superscript size={13} /> Superscript
          </button>
          <button type="button" onClick={() => runMoreCommand('indent')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <Indent size={13} /> Indent
          </button>
          <button type="button" onClick={() => runMoreCommand('outdent')} className="px-2 py-1 rounded hover:bg-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1.5">
            <Outdent size={13} /> Outdent
          </button>
          <button type="button" onClick={() => setPopover(null)} className="p-1 text-zinc-400 hover:text-white ml-auto">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Community Plugin Actions Popover */}
      {popover === 'plugins' && pluginActions.length > 0 && (
        <div className="mt-1.5 p-2 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-wrap items-center gap-1 text-xs shadow-xl">
          {pluginActions.map(action => (
            <button
              key={action.key}
              type="button"
              onClick={() => {
                onRunPluginAction?.(action.key);
                setPopover(null);
              }}
              className="px-2.5 py-1 rounded hover:bg-zinc-800 text-zinc-200 hover:text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title={action.shortcut ? `${action.label} (${action.shortcut})` : action.label}
            >
              <Puzzle size={12} className="text-cyan-400 shrink-0" />
              <span>{action.label}</span>
              {action.shortcut && (
                <span className="text-[10px] font-mono text-zinc-500">{action.shortcut}</span>
              )}
            </button>
          ))}
          <button type="button" onClick={() => setPopover(null)} className="p-1 text-zinc-400 hover:text-white ml-auto">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Inline Popovers for Link / Image / Table */}
      {popover === 'link' && (
        <div className="mt-1.5 p-2 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-wrap items-center gap-2 text-xs">
          <input
            type="text"
            placeholder="Label (optional)"
            value={linkLabel}
            onChange={e => setLinkLabel(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-white w-40 focus:outline-none focus:border-cyan-500"
          />
          <input
            type="text"
            placeholder="https://example.com"
            value={linkUrl}
            onChange={e => setLinkUrl(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-white flex-1 min-w-[180px] focus:outline-none focus:border-cyan-500"
          />
          <button
            onClick={() => {
              onCommand('link', { label: linkLabel, url: linkUrl });
              setPopover(null);
            }}
            className="bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1 rounded font-medium"
          >
            Insert Link
          </button>
          <button onClick={() => setPopover(null)} className="p-1 text-zinc-400 hover:text-white">
            <X size={14} />
          </button>
        </div>
      )}

      {popover === 'image' && (
        <div className="mt-1.5 p-2 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-wrap items-center gap-2 text-xs">
          <input
            type="text"
            placeholder="Alt text"
            value={linkLabel}
            onChange={e => setLinkLabel(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-white w-36 focus:outline-none focus:border-cyan-500"
          />
          <input
            type="text"
            placeholder="Image URL..."
            value={linkUrl}
            onChange={e => setLinkUrl(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-white flex-1 min-w-[160px] focus:outline-none focus:border-cyan-500"
          />
          <button
            onClick={() => {
              onCommand('image', { label: linkLabel, url: linkUrl });
              setPopover(null);
            }}
            className="bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1 rounded font-medium"
          >
            Insert URL
          </button>
          <label className="bg-zinc-800 hover:bg-zinc-700 text-zinc-200 px-3 py-1 rounded cursor-pointer font-medium">
            Attach Local File
            <input
              type="file"
              multiple
              accept={SUPPORTED_IMAGE_ACCEPT}
              onChange={e => void handleImageFile(e)}
              className="hidden"
            />
          </label>
          <button onClick={() => setPopover(null)} className="p-1 text-zinc-400 hover:text-white">
            <X size={14} />
          </button>
        </div>
      )}
      {popover === 'table' && (
        <div
          className="mt-1.5 p-3 bg-zinc-950 border border-zinc-800 rounded-xl shadow-2xl w-fit text-xs space-y-2.5 z-40"
          onMouseLeave={() => setTableHover({ rows: 0, cols: 0 })}
        >
          <div className="flex items-center justify-between gap-4">
            <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
              <Table size={13} className="text-cyan-400" /> Insert Table
            </span>
            <button
              type="button"
              onClick={() => setPopover(null)}
              className="p-0.5 text-zinc-400 hover:text-white rounded"
              aria-label="Close table picker"
            >
              <X size={13} />
            </button>
          </div>

          <div
            className="grid gap-1 p-1.5 bg-zinc-900/90 border border-zinc-800 rounded-lg"
            style={{ gridTemplateColumns: 'repeat(10, minmax(0, 1fr))' }}
          >
            {Array.from({ length: 10 }, (_, rIdx) =>
              Array.from({ length: 10 }, (_, cIdx) => {
                const r = rIdx + 1;
                const c = cIdx + 1;
                const active = r <= tableHover.rows && c <= tableHover.cols;
                return (
                  <button
                    key={`${r}_${c}`}
                    type="button"
                    onMouseEnter={() => setTableHover({ rows: r, cols: c })}
                    onFocus={() => setTableHover({ rows: r, cols: c })}
                    onClick={() => {
                      onCommand('table', { rows: r, cols: c });
                      setPopover(null);
                    }}
                    className={`w-4 h-4 rounded-[3px] border transition ${
                      active
                        ? 'bg-cyan-500/45 border-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.28)]'
                        : 'bg-zinc-950 border-zinc-700/80 hover:border-zinc-500'
                    }`}
                    title={`${c} × ${r} table`}
                    aria-label={`Insert ${c} by ${r} table`}
                  />
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between gap-3 pt-0.5">
            <span className="font-mono text-[11px] font-semibold text-cyan-300">
              {tableHover.cols > 0 && tableHover.rows > 0
                ? `${tableHover.cols} × ${tableHover.rows}`
                : 'Select size'}
            </span>
            <button
              type="button"
              onClick={() => setShowCustomTable(prev => !prev)}
              className="text-[11px] text-zinc-400 hover:text-cyan-300 underline-offset-2 hover:underline"
            >
              {showCustomTable ? 'Hide Custom' : 'Custom...'}
            </button>
          </div>

          {showCustomTable && (
            <div className="pt-2 border-t border-zinc-800 flex items-center gap-2">
              <label className="flex items-center gap-1 text-[11px] text-zinc-400">
                Cols
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={customTableCols}
                  onChange={e => setCustomTableCols(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
                  className="w-12 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5 text-white text-center"
                />
              </label>
              <span className="text-zinc-500">×</span>
              <label className="flex items-center gap-1 text-[11px] text-zinc-400">
                Rows
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={customTableRows}
                  onChange={e => setCustomTableRows(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                  className="w-12 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5 text-white text-center"
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  onCommand('table', { rows: customTableRows, cols: customTableCols });
                  setPopover(null);
                }}
                className="ml-auto bg-cyan-600 hover:bg-cyan-500 text-white px-2.5 py-1 rounded font-medium text-[11px]"
              >
                Insert
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
