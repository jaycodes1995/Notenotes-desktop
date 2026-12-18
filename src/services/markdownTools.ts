import { EditorView } from '@codemirror/view';

export type RichMarkdownCommand =
  | 'bold'
  | 'italic'
  | 'strikethrough'
  | 'highlight'
  | 'inlineCode'
  | 'codeBlock'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bulletList'
  | 'orderedList'
  | 'checkbox'
  | 'blockquote'
  | 'link'
  | 'wikilink'
  | 'image'
  | 'table'
  | 'hr'
  | 'mathInline'
  | 'mathBlock'
  | 'mermaid'
  | 'callout'
  | 'footnote'
  | 'subscript'
  | 'superscript'
  | 'toc'
  | 'timestamp'
  | 'indent'
  | 'outdent';

function wrapSelection(view: EditorView, prefix: string, suffix = prefix, placeholder = 'text') {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);

  // Toggle off if already wrapped
  const before = view.state.sliceDoc(Math.max(0, from - prefix.length), from);
  const after = view.state.sliceDoc(to, Math.min(view.state.doc.length, to + suffix.length));
  if (before === prefix && after === suffix) {
    view.dispatch({
      changes: [
        { from: from - prefix.length, to: from, insert: '' },
        { from: to, to: to + suffix.length, insert: '' },
      ],
      selection: { anchor: from - prefix.length, head: to - prefix.length },
    });
    view.focus();
    return;
  }

  const inner = selected || placeholder;
  const insertText = `${prefix}${inner}${suffix}`;
  view.dispatch({
    changes: { from, to, insert: insertText },
    selection: {
      anchor: from + prefix.length,
      head: from + prefix.length + inner.length,
    },
  });
  view.focus();
}

function toggleLinePrefix(view: EditorView, prefix: string) {
  const { from, to } = view.state.selection.main;
  const startLine = view.state.doc.lineAt(from).number;
  const endLine = view.state.doc.lineAt(to).number;

  const changes: { from: number; to: number; insert: string }[] = [];
  for (let lineNum = startLine; lineNum <= endLine; lineNum++) {
    const line = view.state.doc.line(lineNum);
    if (line.text.startsWith(prefix)) {
      changes.push({ from: line.from, to: line.from + prefix.length, insert: '' });
    } else {
      // If toggling a heading, replace existing heading prefix
      const headingReplace = /^#{1,6}\s+/.test(prefix) ? line.text.match(/^#{1,6}\s+/) : null;
      if (headingReplace) {
        changes.push({ from: line.from, to: line.from + headingReplace[0].length, insert: prefix });
      } else {
        changes.push({ from: line.from, to: line.from, insert: prefix });
      }
    }
  }

  view.dispatch({ changes });
  view.focus();
}

function insertBlock(view: EditorView, blockText: string, cursorOffsetFromStart?: number) {
  const { from, to } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const needsLeadingNewline = from > line.from && line.text.trim().length > 0;
  const finalInsert = `${needsLeadingNewline ? '\n' : ''}${blockText}`;
  const cursorPos =
    cursorOffsetFromStart !== undefined
      ? from + (needsLeadingNewline ? 1 : 0) + cursorOffsetFromStart
      : from + finalInsert.length;

  view.dispatch({
    changes: { from, to, insert: finalInsert },
    selection: { anchor: cursorPos },
  });
  view.focus();
}

function toggleListType(view: EditorView, kind: 'bullet' | 'ordered' | 'checkbox') {
  const { from, to } = view.state.selection.main;
  const startLine = view.state.doc.lineAt(from).number;
  const endLine = view.state.doc.lineAt(to).number;

  const changes: { from: number; to: number; insert: string }[] = [];
  let orderNum = 1;
  let cursorDelta = 0;

  for (let lineNum = startLine; lineNum <= endLine; lineNum++) {
    const line = view.state.doc.line(lineNum);
    const text = line.text;
    const taskMatch = text.match(/^(\s*)([-*+]\s+\[[ xX]\]\s+)(.*)$/);
    const bulletMatch = !taskMatch ? text.match(/^(\s*)([-*+]\s+)(.*)$/) : null;
    const orderedMatch = !taskMatch && !bulletMatch ? text.match(/^(\s*)(\d+[.)]\s+)(.*)$/) : null;
    const indentOnly = text.match(/^(\s*)/)?.[1] ?? '';

    const currentPrefixLen = taskMatch
      ? taskMatch[1].length + taskMatch[2].length
      : bulletMatch
      ? bulletMatch[1].length + bulletMatch[2].length
      : orderedMatch
      ? orderedMatch[1].length + orderedMatch[2].length
      : indentOnly.length;

    let replacement = '';
    if (kind === 'bullet') {
      if (bulletMatch) {
        replacement = bulletMatch[1];
      } else {
        replacement = `${indentOnly}- `;
      }
    } else if (kind === 'ordered') {
      if (orderedMatch) {
        replacement = orderedMatch[1];
      } else {
        replacement = `${indentOnly}${orderNum}. `;
        orderNum++;
      }
    } else {
      if (taskMatch) {
        replacement = taskMatch[1];
      } else {
        replacement = `${indentOnly}- [ ] `;
      }
    }

    changes.push({
      from: line.from,
      to: line.from + currentPrefixLen,
      insert: replacement,
    });

    if (lineNum === endLine) {
      cursorDelta = replacement.length - currentPrefixLen;
    }
  }

  const nextPos = Math.max(0, Math.min(view.state.doc.length + cursorDelta, to + cursorDelta));
  view.dispatch({
    changes,
    ...(from === to ? { selection: { anchor: nextPos } } : {}),
  });
  view.focus();
}

export function buildMarkdownTable(rows = 3, cols = 3): string {
  const header = `| ${Array.from({ length: cols }, (_, i) => `Header ${i + 1}`).join(' | ')} |`;
  const divider = `| ${Array.from({ length: cols }, () => ':---').join(' | ')} |`;
  const bodyRows = Array.from({ length: Math.max(1, rows - 1) }, () =>
    `| ${Array.from({ length: cols }, () => '').join(' | ')} |`
  );
  return `${header}\n${divider}\n${bodyRows.join('\n')}\n`;
}

export function applyRichMarkdownCommand(
  view: EditorView | null,
  command: RichMarkdownCommand,
  options?: { url?: string; label?: string; rows?: number; cols?: number }
) {
  if (!view) return;

  switch (command) {
    case 'bold':
      wrapSelection(view, '**', '**', 'bold text');
      break;
    case 'italic':
      wrapSelection(view, '*', '*', 'italic text');
      break;
    case 'strikethrough':
      wrapSelection(view, '~~', '~~', 'strikethrough');
      break;
    case 'highlight':
      wrapSelection(view, '==', '==', 'highlighted');
      break;
    case 'inlineCode':
      wrapSelection(view, '`', '`', 'code');
      break;
    case 'subscript':
      wrapSelection(view, '~', '~', 'sub');
      break;
    case 'superscript':
      wrapSelection(view, '^', '^', 'sup');
      break;
    case 'mathInline':
      wrapSelection(view, '$', '$', 'E = mc^2');
      break;
    case 'h1':
      toggleLinePrefix(view, '# ');
      break;
    case 'h2':
      toggleLinePrefix(view, '## ');
      break;
    case 'h3':
      toggleLinePrefix(view, '### ');
      break;
    case 'bulletList':
      toggleListType(view, 'bullet');
      break;
    case 'orderedList':
      toggleListType(view, 'ordered');
      break;
    case 'checkbox':
      toggleListType(view, 'checkbox');
      break;
    case 'blockquote':
      toggleLinePrefix(view, '> ');
      break;
    case 'indent':
      toggleLinePrefix(view, '  ');
      break;
    case 'outdent': {
      const { from, to } = view.state.selection.main;
      const startLine = view.state.doc.lineAt(from).number;
      const endLine = view.state.doc.lineAt(to).number;
      const changes: { from: number; to: number; insert: string }[] = [];
      for (let ln = startLine; ln <= endLine; ln++) {
        const line = view.state.doc.line(ln);
        const match = line.text.match(/^(\t| {1,2})/);
        if (match) {
          changes.push({ from: line.from, to: line.from + match[0].length, insert: '' });
        }
      }
      if (changes.length > 0) view.dispatch({ changes });
      view.focus();
      break;
    }
    case 'codeBlock': {
      const { from, to } = view.state.selection.main;
      const sel = view.state.sliceDoc(from, to) || 'console.log("NoteNotes");';
      insertBlock(view, `\`\`\`typescript\n${sel}\n\`\`\`\n`, 3);
      break;
    }
    case 'mathBlock': {
      const { from, to } = view.state.selection.main;
      const sel = view.state.sliceDoc(from, to) || '\\sum_{i=1}^{n} x_i';
      insertBlock(view, `$$\n${sel}\n$$\n`);
      break;
    }
    case 'mermaid':
      insertBlock(view, `\`\`\`mermaid\ngraph TD\n  A[Start] --> B[Idea]\n  B --> C[Action]\n\`\`\`\n`);
      break;
    case 'callout':
      insertBlock(view, `> [!NOTE]\n> Key callout note here.\n`);
      break;
    case 'link': {
      const { from, to } = view.state.selection.main;
      const sel = view.state.sliceDoc(from, to) || options?.label || 'Link Text';
      const url = options?.url || 'https://';
      const snippet = `[${sel}](${url})`;
      view.dispatch({
        changes: { from, to, insert: snippet },
        selection: { anchor: from + sel.length + 3, head: from + snippet.length - 1 },
      });
      view.focus();
      break;
    }
    case 'wikilink':
      wrapSelection(view, '[[', ']]', 'Note Title');
      break;
    case 'image': {
      const { from, to } = view.state.selection.main;
      const alt = view.state.sliceDoc(from, to) || options?.label || 'Image description';
      const url = options?.url || 'https://';
      const snippet = `![${alt}](${url})`;
      view.dispatch({
        changes: { from, to, insert: snippet },
        selection: { anchor: from + alt.length + 4, head: from + snippet.length - 1 },
      });
      view.focus();
      break;
    }
    case 'table':
      insertBlock(view, buildMarkdownTable(options?.rows || 3, options?.cols || 3));
      break;
    case 'hr':
      insertBlock(view, `\n---\n`);
      break;
    case 'footnote': {
      const docText = view.state.doc.toString();
      const existing = docText.match(/\[\^(\d+)\]/g) || [];
      const nextNum = existing.length + 1;
      const { from, to } = view.state.selection.main;
      const ref = `[^${nextNum}]`;
      const def = `\n\n[^${nextNum}]: Footnote explanation`;
      view.dispatch({
        changes: [
          { from, to, insert: ref },
          { from: view.state.doc.length, to: view.state.doc.length, insert: def },
        ],
        selection: { anchor: from + ref.length },
      });
      view.focus();
      break;
    }
    case 'toc':
      insertBlock(view, `[TOC]\n`);
      break;
    case 'timestamp': {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: stamp },
        selection: { anchor: from + stamp.length },
      });
      view.focus();
      break;
    }
  }
}

/**
 * Safe remark plugin adding Joplin extended Markdown syntax without raw HTML injection:
 * - ==highlight== -> <mark>
 * - ^superscript^ -> <sup>
 * - ~subscript~ -> <sub>
 * - [[WikiLink]] -> clickable link (#wikilink:Title)
 * - [TOC] -> dynamic clickable heading list
 */
export function remarkJoplinExtensions() {
  return (tree: any) => {
    const headings: { depth: number; text: string }[] = [];
    let tableTaskCounter = 0;

    const collectHeadings = (node: any) => {
      if (node.type === 'heading') {
        const text = extractText(node);
        if (text) headings.push({ depth: node.depth || 1, text });
      }
      if (Array.isArray(node.children)) {
        node.children.forEach(collectHeadings);
      }
    };
    collectHeadings(tree);

    const transformTableCell = (cellNode: any) => {
      if (!Array.isArray(cellNode.children) || cellNode.children.length === 0) return;

      // Split phrasing children into logical lines at <br> html nodes, break nodes, or literal \n
      const logicalLines: any[][] = [[]];
      for (const child of cellNode.children) {
        if (
          child.type === 'break' ||
          (child.type === 'html' &&
            typeof child.value === 'string' &&
            /^<br\s*\/?>$/i.test(child.value.trim()))
        ) {
          logicalLines.push([]);
          continue;
        }
        if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('\n')) {
          const parts = child.value.split(/\r?\n/);
          for (let i = 0; i < parts.length; i++) {
            if (parts[i].length > 0) {
              logicalLines[logicalLines.length - 1].push({ type: 'text', value: parts[i] });
            }
            if (i < parts.length - 1) {
              logicalLines.push([]);
            }
          }
          continue;
        }
        logicalLines[logicalLines.length - 1].push(child);
      }

      const isListLine = (lineNodes: any[]) => {
        const first = lineNodes[0];
        if (!first || first.type !== 'text' || typeof first.value !== 'string') return false;
        return /^\s*(?:[-*+]\s+\[[ xX]\]|[-*+]\s+|\d+[.)]\s+)/.test(first.value);
      };

      // Fast path: single plain line without breaks or list markers
      if (logicalLines.length <= 1 && !isListLine(logicalLines[0] || [])) {
        return;
      }

      type ClassifiedLine =
        | { kind: 'task'; checked: boolean; nodes: any[] }
        | { kind: 'bullet'; nodes: any[] }
        | { kind: 'ordered'; start: number; nodes: any[] }
        | { kind: 'plain'; nodes: any[] };

      const classified: ClassifiedLine[] = logicalLines.map(lineNodes => {
        const first = lineNodes[0];
        if (first && first.type === 'text' && typeof first.value === 'string') {
          const textVal = first.value;
          const taskM = textVal.match(/^(\s*)[-*+]\s+\[([ xX])\](?:\s+(.*)|)$/);
          if (taskM) {
            const restText = taskM[3] ?? '';
            const restNodes =
              restText.length > 0
                ? [{ type: 'text', value: restText }, ...lineNodes.slice(1)]
                : lineNodes.slice(1);
            return { kind: 'task', checked: taskM[2].toLowerCase() === 'x', nodes: restNodes };
          }
          const bulletM = textVal.match(/^(\s*)[-*+]\s+(.*)$/);
          if (bulletM) {
            const restText = bulletM[2] ?? '';
            const restNodes =
              restText.length > 0
                ? [{ type: 'text', value: restText }, ...lineNodes.slice(1)]
                : lineNodes.slice(1);
            return { kind: 'bullet', nodes: restNodes };
          }
          const orderedM = textVal.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
          if (orderedM) {
            const restText = orderedM[3] ?? '';
            const restNodes =
              restText.length > 0
                ? [{ type: 'text', value: restText }, ...lineNodes.slice(1)]
                : lineNodes.slice(1);
            return {
              kind: 'ordered',
              start: Math.max(1, parseInt(orderedM[2], 10) || 1),
              nodes: restNodes,
            };
          }
        }
        return { kind: 'plain', nodes: lineNodes };
      });

      const hasAnyList = classified.some(item => item.kind !== 'plain');

      // Pure multi-line plain text (no lists): emit inline lines separated by break nodes
      if (!hasAnyList) {
        const inlineOut: any[] = [];
        for (let i = 0; i < classified.length; i++) {
          const lineNodes = classified[i].nodes;
          if (lineNodes.length > 0) {
            inlineOut.push(...lineNodes);
          }
          if (i < classified.length - 1) {
            inlineOut.push({ type: 'break' });
          }
        }
        cellNode.children = inlineOut;
        return;
      }

      // Mixed or list cell: group consecutive items of same list kind into compact lists/paragraphs
      const blockOut: any[] = [];
      let idx = 0;
      while (idx < classified.length) {
        const item = classified[idx];
        if (item.kind === 'task') {
          const listItems: any[] = [];
          while (idx < classified.length && classified[idx].kind === 'task') {
            const cur = classified[idx] as Extract<ClassifiedLine, { kind: 'task' }>;
            const taskIdx = tableTaskCounter++;
            const checkboxNode = {
              type: 'emphasis',
              data: {
                hName: 'input',
                hProperties: {
                  type: 'checkbox',
                  checked: cur.checked,
                  'data-table-task-idx': String(taskIdx),
                },
              },
              children: [],
            };
            const textSpan = cur.checked
              ? [
                  {
                    type: 'emphasis',
                    data: { hName: 'span', hProperties: { className: 'nn-preview-task-done' } },
                    children: cur.nodes.length > 0 ? cur.nodes : [{ type: 'text', value: '' }],
                  },
                ]
              : cur.nodes;
            listItems.push({
              type: 'listItem',
              spread: false,
              data: { hProperties: { className: 'task-list-item nn-preview-cell-task-item' } },
              children: [{ type: 'paragraph', children: [checkboxNode, ...textSpan] }],
            });
            idx++;
          }
          blockOut.push({
            type: 'list',
            ordered: false,
            spread: false,
            data: { hProperties: { className: 'nn-preview-cell-list nn-preview-cell-tasks' } },
            children: listItems,
          });
        } else if (item.kind === 'bullet') {
          const listItems: any[] = [];
          while (idx < classified.length && classified[idx].kind === 'bullet') {
            const cur = classified[idx] as Extract<ClassifiedLine, { kind: 'bullet' }>;
            listItems.push({
              type: 'listItem',
              spread: false,
              children: [
                {
                  type: 'paragraph',
                  children: cur.nodes.length > 0 ? cur.nodes : [{ type: 'text', value: '' }],
                },
              ],
            });
            idx++;
          }
          blockOut.push({
            type: 'list',
            ordered: false,
            spread: false,
            data: { hProperties: { className: 'nn-preview-cell-list' } },
            children: listItems,
          });
        } else if (item.kind === 'ordered') {
          const startNum = item.start;
          const listItems: any[] = [];
          while (idx < classified.length && classified[idx].kind === 'ordered') {
            const cur = classified[idx] as Extract<ClassifiedLine, { kind: 'ordered' }>;
            listItems.push({
              type: 'listItem',
              spread: false,
              children: [
                {
                  type: 'paragraph',
                  children: cur.nodes.length > 0 ? cur.nodes : [{ type: 'text', value: '' }],
                },
              ],
            });
            idx++;
          }
          blockOut.push({
            type: 'list',
            ordered: true,
            start: startNum,
            spread: false,
            data: { hProperties: { className: 'nn-preview-cell-list nn-preview-cell-ordered' } },
            children: listItems,
          });
        } else {
          const paraNodes: any[] = [];
          while (idx < classified.length && classified[idx].kind === 'plain') {
            const curNodes = classified[idx].nodes;
            if (curNodes.length > 0) {
              paraNodes.push(...curNodes);
            }
            if (idx + 1 < classified.length && classified[idx + 1].kind === 'plain') {
              paraNodes.push({ type: 'break' });
            }
            idx++;
          }
          if (paraNodes.length > 0) {
            blockOut.push({
              type: 'paragraph',
              data: { hProperties: { className: 'nn-preview-cell-p' } },
              children: paraNodes,
            });
          }
        }
      }

      if (blockOut.length > 0) {
        cellNode.children = blockOut;
      }
    };

    const transformNode = (node: any) => {
      if (!Array.isArray(node.children)) return;

      if (node.type === 'tableCell') {
        transformTableCell(node);
      }

      const nextChildren: any[] = [];
      for (const child of node.children) {
        // Replace standalone [TOC] paragraph
        if (
          child.type === 'paragraph' &&
          child.children?.length === 1 &&
          child.children[0].type === 'text' &&
          child.children[0].value.trim() === '[TOC]'
        ) {
          nextChildren.push({
            type: 'blockquote',
            data: { hProperties: { className: 'border border-zinc-800 rounded-lg p-3 bg-zinc-900/60 not-italic' } },
            children: [
              {
                type: 'paragraph',
                children: [{ type: 'strong', children: [{ type: 'text', value: 'Table of Contents' }] }],
              },
              ...(headings.length > 0
                ? [
                    {
                      type: 'list',
                      ordered: false,
                      children: headings.map(h => ({
                        type: 'listItem',
                        children: [
                          {
                            type: 'paragraph',
                            children: [
                              { type: 'text', value: `${'  '.repeat(Math.max(0, h.depth - 1))}${h.text}` },
                            ],
                          },
                        ],
                      })),
                    },
                  ]
                : [{ type: 'paragraph', children: [{ type: 'text', value: 'No headings in note.' }] }]),
            ],
          });
          continue;
        }

        if (child.type === 'text' && typeof child.value === 'string') {
          nextChildren.push(...splitInlineJoplinTokens(child.value));
        } else {
          transformNode(child);
          nextChildren.push(child);
        }
      }
      node.children = nextChildren;
    };

    transformNode(tree);
  };
}

function splitRawTableCellsPreservingDelimiters(lineText: string): {
  prefix: string;
  cells: string[];
  suffix: string;
} {
  const leadingMatch = lineText.match(/^(\s*\|?)/);
  const prefix = leadingMatch ? leadingMatch[1] : '';
  let rest = lineText.slice(prefix.length);

  let suffix = '';
  const trailingMatch = rest.match(/((?<!\\)\|\s*)$/);
  if (trailingMatch) {
    suffix = trailingMatch[1];
    rest = rest.slice(0, rest.length - suffix.length);
  }

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '\\' && i + 1 < rest.length && rest[i + 1] === '|') {
      current += '\\|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current);
  return { prefix, cells, suffix };
}

function isGfmTableSeparatorRow(lineText: string): boolean {
  const trimmed = lineText.trim();
  if (!trimmed || !trimmed.includes('|')) return false;
  const { cells } = splitRawTableCellsPreservingDelimiters(trimmed);
  return cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()));
}

function isGfmTableCandidateRow(lineText: string): boolean {
  const trimmed = lineText.trim();
  if (!trimmed || !trimmed.includes('|')) return false;
  if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) return false;
  if (/^#{1,6}\s/.test(trimmed)) return false;
  if (trimmed.startsWith('>')) return false;
  return /(^|[^\\])\|/.test(trimmed);
}

/**
 * Toggles the Nth task checkbox (`- [ ]` <-> `- [x]`) located inside GFM table cells
 * without shifting non-table task checkbox indices or altering surrounding table formatting.
 */
export function toggleTableTaskByIndex(content: string, targetTaskIdx: number): string {
  if (targetTaskIdx < 0) return content;
  const lines = content.split('\n');
  let inFence = false;
  let seen = 0;
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      i++;
      continue;
    }

    if (
      !inFence &&
      i + 1 < lines.length &&
      isGfmTableCandidateRow(lines[i]) &&
      isGfmTableSeparatorRow(lines[i + 1])
    ) {
      const rowIndices: number[] = [i];
      let cursor = i + 2;
      while (cursor < lines.length) {
        const bTrim = lines[cursor].trim();
        if (bTrim.startsWith('```') || bTrim.startsWith('~~~')) break;
        if (!isGfmTableCandidateRow(lines[cursor])) break;
        rowIndices.push(cursor);
        cursor++;
      }

      for (const rowLn of rowIndices) {
        const parsed = splitRawTableCellsPreservingDelimiters(lines[rowLn]);
        let modified = false;
        const nextCells = parsed.cells.map(rawCell => {
          if (modified) return rawCell;
          const parts = rawCell.split(/(<br\s*\/?>)/i);
          for (let p = 0; p < parts.length; p += 2) {
            const m = parts[p].match(/^(\s*[-*+]\s+\[)([ xX])(\](?:\s.*|))$/);
            if (m) {
              if (seen === targetTaskIdx) {
                const nextMark = m[2].toLowerCase() === 'x' ? ' ' : 'x';
                parts[p] = `${m[1]}${nextMark}${m[3]}`;
                modified = true;
                break;
              }
              seen++;
            }
          }
          return parts.join('');
        });

        if (modified) {
          lines[rowLn] = `${parsed.prefix}${nextCells.join('|')}${parsed.suffix}`;
          return lines.join('\n');
        }
      }

      i = cursor;
      continue;
    }

    i++;
  }

  return content;
}

function extractText(node: any): string {
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children)) return node.children.map(extractText).join('');
  return '';
}

function splitInlineJoplinTokens(text: string): any[] {
  const pattern = /(==[^=\n]+==|\[\[[^\]\n]+\]\]|\^[^^\s\n]+\^|~[^~\s\n]+~)/g;
  const nodes: any[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('==') && token.endsWith('==')) {
      nodes.push({
        type: 'emphasis',
        data: {
          hName: 'mark',
          hProperties: { className: 'bg-amber-400/25 text-amber-200 px-1 rounded' },
        },
        children: [{ type: 'text', value: token.slice(2, -2) }],
      });
    } else if (token.startsWith('[[') && token.endsWith(']]')) {
      const target = token.slice(2, -2).split('|')[0].trim();
      const label = token.slice(2, -2).split('|')[1]?.trim() || target;
      nodes.push({
        type: 'link',
        url: `#wikilink:${encodeURIComponent(target)}`,
        data: { hProperties: { className: 'text-cyan-400 underline decoration-cyan-500/50 hover:text-cyan-300' } },
        children: [{ type: 'text', value: label }],
      });
    } else if (token.startsWith('^') && token.endsWith('^')) {
      nodes.push({
        type: 'emphasis',
        data: { hName: 'sup' },
        children: [{ type: 'text', value: token.slice(1, -1) }],
      });
    } else if (token.startsWith('~') && token.endsWith('~')) {
      nodes.push({
        type: 'emphasis',
        data: { hName: 'sub' },
        children: [{ type: 'text', value: token.slice(1, -1) }],
      });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push({ type: 'text', value: text.slice(lastIndex) });
  }
  return nodes.length > 0 ? nodes : [{ type: 'text', value: text }];
}

/**
 * Remark plugin that preserves single-newline soft line breaks inside paragraphs
 * and inline phrasing nodes without affecting fenced code blocks or list splits.
 */
export function remarkSoftLineBreaks() {
  return (tree: any) => {
    const visit = (node: any) => {
      if (!Array.isArray(node.children)) return;
      const nextChildren: any[] = [];
      for (const child of node.children) {
        if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('\n')) {
          const parts = child.value.split(/\r?\n/);
          for (let i = 0; i < parts.length; i++) {
            if (parts[i]) {
              nextChildren.push({ type: 'text', value: parts[i] });
            }
            if (i < parts.length - 1) {
              nextChildren.push({ type: 'break' });
            }
          }
        } else {
          visit(child);
          nextChildren.push(child);
        }
      }
      node.children = nextChildren;
    };
    visit(tree);
  };
}

