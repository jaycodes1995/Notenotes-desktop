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
  X,
} from 'lucide-react';
import { HotstringMap, ShortcutActionId, ShortcutMap } from '../types/note';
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
}

export const RichMarkdownToolbar: React.FC<RichMarkdownToolbarProps> = ({
  shortcuts,
  hotstrings,
  disabled = false,
  onCommand,
  onOpenShortcutsModal,
  showFindReplace,
  onToggleFindReplace,
}) => {
  const [popover, setPopover] = useState<'link' | 'image' | 'table' | null>(null);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('https://');
  const [tableRows, setTableRows] = useState(3);
  const [tableCols, setTableCols] = useState(3);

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

  return (
    <div className="bg-zinc-900/70 border-b border-zinc-800 px-3 py-1.5 relative shrink-0 select-none">
      <div className="flex items-center flex-wrap gap-0.5 text-xs">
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

        <div className="w-px h-4 bg-zinc-800 mx-1" />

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
        <button type="button" disabled={disabled} onClick={() => onCommand('subscript')} className={btnCls} title={tip('Subscript ~sub~', 'md.subscript')}>
          <Subscript size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('superscript')} className={btnCls} title={tip('Superscript ^sup^', 'md.superscript')}>
          <Superscript size={14} />
        </button>

        <div className="w-px h-4 bg-zinc-800 mx-1" />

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
        <button type="button" disabled={disabled} onClick={() => onCommand('indent')} className={btnCls} title="Indent Line">
          <Indent size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('outdent')} className={btnCls} title="Outdent Line">
          <Outdent size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('blockquote')} className={btnCls} title={tip('Blockquote', 'md.blockquote')}>
          <Quote size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('callout')} className={btnCls} title={tip('Callout [!NOTE]', 'md.callout')}>
          <AlertCircle size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('codeBlock')} className={btnCls} title={tip('Code Block', 'md.codeBlock')}>
          <FileCode2 size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('hr')} className={btnCls} title={tip('Horizontal Divider ---', 'md.hr')}>
          <Minus size={14} />
        </button>

        <div className="w-px h-4 bg-zinc-800 mx-1" />

        {/* Links, Tables, Math, Mermaid & Joplin Inserts */}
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
          onClick={() => setPopover(popover === 'table' ? null : 'table')}
          className={`${btnCls} ${popover === 'table' ? 'bg-zinc-800 text-cyan-400' : ''}`}
          title={tip('Insert Table', 'md.table')}
        >
          <Table size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('mathBlock')} className={btnCls} title={tip('Math / KaTeX Block $$', 'md.mathBlock')}>
          <Sigma size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('mermaid')} className={btnCls} title={tip('Mermaid Diagram', 'md.mermaid')}>
          <GitBranch size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('footnote')} className={btnCls} title={tip('Insert Footnote [^1]', 'md.footnote')}>
          <Asterisk size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('toc')} className={btnCls} title={tip('Insert [TOC]', 'md.toc')}>
          <ListTree size={14} />
        </button>
        <button type="button" disabled={disabled} onClick={() => onCommand('timestamp')} className={btnCls} title={tip('Insert Date & Time', 'md.timestamp')}>
          <CalendarClock size={14} />
        </button>

        <div className="flex-1" />

        {/* Find & Customize Shortcuts */}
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
          title={tip('Customize Rich Markdown Shortcuts', 'app.openOptions')}
        >
          <Keyboard size={13} />
          <span className="hidden xl:inline">Shortcuts</span>
        </button>
      </div>

      {/* Inline Popovers for Link / Image / Table */}
      {popover === 'link' && (
        <div className="mt-2 p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-wrap items-center gap-2 text-xs">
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
        <div className="mt-2 p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-wrap items-center gap-2 text-xs">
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
        <div className="mt-2 p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg flex items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5 text-zinc-300">
            Rows
            <input
              type="number"
              min={2}
              max={20}
              value={tableRows}
              onChange={e => setTableRows(Math.max(2, Number(e.target.value)))}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-white w-16"
            />
          </label>
          <label className="flex items-center gap-1.5 text-zinc-300">
            Cols
            <input
              type="number"
              min={1}
              max={12}
              value={tableCols}
              onChange={e => setTableCols(Math.max(1, Number(e.target.value)))}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-white w-16"
            />
          </label>
          <button
            onClick={() => {
              onCommand('table', { rows: tableRows, cols: tableCols });
              setPopover(null);
            }}
            className="bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1 rounded font-medium"
          >
            Insert {tableRows}×{tableCols} Table
          </button>
          <button onClick={() => setPopover(null)} className="p-1 text-zinc-400 hover:text-white ml-auto">
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
};
