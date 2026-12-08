import { RichMarkdownCommand } from '../markdownTools';
import { PluginSlashCommand } from '../../types/plugin';

export interface SlashCommandItem {
  id: string;
  label: string;
  description: string;
  keywords: string[];
  command?: RichMarkdownCommand;
  pluginSlashKey?: string;
  badge: string;
}

export const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'h1',
    label: 'Heading 1',
    description: 'Large section heading (# )',
    keywords: ['h1', 'heading', 'title'],
    command: 'h1',
    badge: 'H1',
  },
  {
    id: 'h2',
    label: 'Heading 2',
    description: 'Medium section heading (## )',
    keywords: ['h2', 'heading', 'subtitle'],
    command: 'h2',
    badge: 'H2',
  },
  {
    id: 'h3',
    label: 'Heading 3',
    description: 'Small section heading (### )',
    keywords: ['h3', 'heading'],
    command: 'h3',
    badge: 'H3',
  },
  {
    id: 'checkbox',
    label: 'Checklist / To-do',
    description: 'Interactive task item (- [ ])',
    keywords: ['todo', 'task', 'checkbox', 'check'],
    command: 'checkbox',
    badge: '[ ]',
  },
  {
    id: 'bulletList',
    label: 'Bullet List',
    description: 'Unordered list item (- )',
    keywords: ['bullet', 'list', 'ul'],
    command: 'bulletList',
    badge: '•',
  },
  {
    id: 'orderedList',
    label: 'Numbered List',
    description: 'Ordered list item (1. )',
    keywords: ['number', 'ordered', 'ol', 'list'],
    command: 'orderedList',
    badge: '1.',
  },
  {
    id: 'codeBlock',
    label: 'Code Block',
    description: 'Fenced syntax code block (```)',
    keywords: ['code', 'codeblock', 'snippet'],
    command: 'codeBlock',
    badge: '</>',
  },
  {
    id: 'table',
    label: 'Table',
    description: 'Insert a 3×3 Markdown table',
    keywords: ['table', 'grid', 'columns'],
    command: 'table',
    badge: '⊞',
  },
  {
    id: 'blockquote',
    label: 'Blockquote',
    description: 'Quoted text block (> )',
    keywords: ['quote', 'blockquote'],
    command: 'blockquote',
    badge: '“',
  },
  {
    id: 'callout',
    label: 'Callout Box',
    description: 'Highlighted [!NOTE] admonition',
    keywords: ['callout', 'note', 'admonition'],
    command: 'callout',
    badge: '!',
  },
  {
    id: 'hr',
    label: 'Divider',
    description: 'Horizontal rule (---)',
    keywords: ['divider', 'hr', 'line', 'separator'],
    command: 'hr',
    badge: '—',
  },
  {
    id: 'image',
    label: 'Image',
    description: 'Insert local image or image URL',
    keywords: ['image', 'img', 'photo', 'picture'],
    command: 'image',
    badge: 'IMG',
  },
  {
    id: 'mathBlock',
    label: 'Math Block',
    description: 'Display KaTeX equation ($$)',
    keywords: ['math', 'katex', 'equation', 'latex'],
    command: 'mathBlock',
    badge: '∑',
  },
  {
    id: 'mermaid',
    label: 'Mermaid Diagram',
    description: 'Flowchart or diagram block',
    keywords: ['mermaid', 'diagram', 'chart', 'flow'],
    command: 'mermaid',
    badge: '◇',
  },
  {
    id: 'timestamp',
    label: 'Date & Time',
    description: 'Insert current timestamp',
    keywords: ['date', 'time', 'now', 'timestamp'],
    command: 'timestamp',
    badge: '🕒',
  },
];

export function filterSlashCommands(
  query: string,
  pluginCommands: PluginSlashCommand[] = []
): SlashCommandItem[] {
  const mappedPlugins: SlashCommandItem[] = pluginCommands.map(pc => ({
    id: `plugin:${pc.key}`,
    label: pc.label,
    description: pc.description || `/${pc.trigger}`,
    keywords: [pc.trigger.toLowerCase(), pc.label.toLowerCase(), 'plugin'],
    pluginSlashKey: pc.key,
    badge: (pc.icon || 'PLG').slice(0, 4),
  }));

  const combined = mappedPlugins.length > 0 ? [...SLASH_COMMANDS, ...mappedPlugins] : SLASH_COMMANDS;
  const q = query.trim().toLowerCase();
  if (!q) return combined;
  return combined.filter(
    item =>
      item.label.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.keywords.some(k => k.includes(q))
  );
}
