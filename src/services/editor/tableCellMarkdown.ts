import { openExternalUrl } from '../../lib/updater';

export interface RenderTableCellOptions {
  readOnly?: boolean;
  onToggleCheckbox?: (lineIndex: number) => void;
  onOpenExternalLink?: (url: string) => void;
}

type ClassifiedCellLine =
  | { kind: 'task'; checked: boolean; content: string; lineIndex: number }
  | { kind: 'bullet'; content: string; lineIndex: number }
  | { kind: 'ordered'; markerNum: number; content: string; lineIndex: number }
  | { kind: 'plain'; content: string; lineIndex: number };

const BR_TAG_RE = /<br\s*\/?>/gi;
const BR_LINE_SPLIT_RE = /<br\s*\/?>|\r?\n/i;
const SAFE_EXTERNAL_URL_RE = /^(?:https?:\/\/|mailto:|tel:)/i;

/**
 * Converts serialized GFM table cell text (`<br>` line breaks) into editable
 * multi-line plain text (`\n`) for in-cell editing.
 */
export function decodeTableCellToEditable(cellMarkdown: string): string {
  if (!cellMarkdown) return '';
  return cellMarkdown.replace(BR_TAG_RE, '\n');
}

/**
 * Converts editable multi-line cell text into logical cell Markdown (`<br>` for
 * newlines, matching `splitTableRow` parsed cell strings).
 */
export function encodeEditableToTableCellMarkdown(rawEditable: string): string {
  if (!rawEditable) return '';
  return rawEditable.replace(/\r\n?/g, '\n').replace(/\n/g, '<br>').trim();
}

/**
 * Escapes a logical table cell value during GFM table serialization while
 * preserving line breaks as `<br>` and literal pipes as `\|`.
 */
export function serializeTableCellValue(value: string): string {
  if (!value) return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '<br>')
    .replace(/(?<!\\)\|/g, '\\|')
    .trim();
}

/**
 * Toggles `- [ ]` <-> `- [x]` on a specific logical line inside a single table cell.
 */
export function toggleTableCellTaskLine(cellMarkdown: string, targetLineIndex: number): string {
  const lines = (cellMarkdown || '').split(BR_LINE_SPLIT_RE);
  if (targetLineIndex < 0 || targetLineIndex >= lines.length) return cellMarkdown;
  const line = lines[targetLineIndex];
  const match = line.match(/^(\s*[-*+]\s+\[)([ xX])(\](?:\s.*|))$/);
  if (!match) return cellMarkdown;
  const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[targetLineIndex] = `${match[1]}${nextMark}${match[3]}`;
  return lines.join('<br>');
}

/**
 * Reads plain editable text from a contentEditable table cell, treating
 * real `<br>` elements and block wrappers as `\n` while ignoring sentinel `<br>` tags.
 */
export function readEditableCellText(cell: HTMLElement): string {
  if (cell.dataset.rendered === 'true') {
    return decodeTableCellToEditable(cell.dataset.rawCellValue || '');
  }

  let out = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue || '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName;
    if (tag === 'BR') {
      if (!el.hasAttribute('data-nn-sentinel')) {
        out += '\n';
      }
      return;
    }
    const isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI';
    if (isBlock && out.length > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
    for (let i = 0; i < el.childNodes.length; i++) {
      walk(el.childNodes[i]);
    }
    if (isBlock && el.nextSibling && !out.endsWith('\n')) {
      out += '\n';
    }
  };

  for (let i = 0; i < cell.childNodes.length; i++) {
    walk(cell.childNodes[i]);
  }
  return out;
}

/**
 * Populates a contentEditable cell with raw multi-line Markdown text and adds a
 * trailing sentinel `<br>` when needed so Chromium visually places the caret on a
 * trailing empty line.
 */
export function setEditableCellText(cell: HTMLElement, text: string): void {
  delete cell.dataset.rendered;
  cell.replaceChildren();
  if (!text) return;
  cell.appendChild(document.createTextNode(text));
  if (text.endsWith('\n')) {
    const sentinel = document.createElement('br');
    sentinel.setAttribute('data-nn-sentinel', 'true');
    cell.appendChild(sentinel);
  }
}

/**
 * Computes exact character offsets inside an editable cell counting text nodes
 * and non-sentinel `<br>` elements consistently with `readEditableCellText`.
 */
export function getEditableCellSelectionOffsets(
  cell: HTMLElement
): { start: number; end: number } | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (cell.dataset.rendered === 'true') return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!cell.contains(range.startContainer) || !cell.contains(range.endContainer)) {
    return null;
  }

  const countToPoint = (targetNode: Node, targetOffset: number): number => {
    let count = 0;
    let found = false;

    const walk = (node: Node) => {
      if (found) return;
      if (node === targetNode) {
        if (node.nodeType === Node.TEXT_NODE) {
          count += Math.min(targetOffset, (node.nodeValue || '').length);
          found = true;
          return;
        }
        // Element container offset: walk childNodes up to targetOffset
        for (let i = 0; i < Math.min(targetOffset, node.childNodes.length); i++) {
          walk(node.childNodes[i]);
          if (found) return;
        }
        found = true;
        return;
      }

      if (node.nodeType === Node.TEXT_NODE) {
        count += (node.nodeValue || '').length;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      const tag = el.tagName;
      if (tag === 'BR') {
        if (!el.hasAttribute('data-nn-sentinel')) {
          count += 1;
        }
        return;
      }
      const isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI';
      if (isBlock && count > 0) {
        count += 1;
      }
      for (let i = 0; i < el.childNodes.length; i++) {
        walk(el.childNodes[i]);
        if (found) return;
      }
    };

    walk(cell);
    return count;
  };

  const start = countToPoint(range.startContainer, range.startOffset);
  const end = countToPoint(range.endContainer, range.endOffset);
  return { start, end: Math.max(start, end) };
}

/**
 * Restores caret / selection range inside an editable cell at character offsets
 * matching `readEditableCellText`.
 */
export function restoreEditableCellSelectionOffsets(
  cell: HTMLElement,
  start: number,
  end: number
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const sel = window.getSelection();
  if (!sel) return;

  const totalLen = readEditableCellText(cell).length;
  const targetStart = Math.max(0, Math.min(start, totalLen));
  const targetEnd = Math.max(targetStart, Math.min(end, totalLen));

  const findNodeAtOffset = (offset: number): { node: Node; offset: number } => {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    let remaining = offset;
    let lastText: Node | null = null;
    let current = walker.nextNode();
    while (current) {
      lastText = current;
      const len = current.nodeValue ? current.nodeValue.length : 0;
      if (remaining <= len) {
        return { node: current, offset: remaining };
      }
      remaining -= len;
      current = walker.nextNode();
    }
    if (lastText) {
      return { node: lastText, offset: lastText.nodeValue ? lastText.nodeValue.length : 0 };
    }
    return { node: cell, offset: 0 };
  };

  const startPos = findNodeAtOffset(targetStart);
  const endPos = findNodeAtOffset(targetEnd);
  const range = document.createRange();
  range.setStart(startPos.node, startPos.offset);
  range.setEnd(endPos.node, endPos.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * Normalizes browser-created `<br>` / `<div>` wrappers inside an active
 * contentEditable cell into a single clean `\n`-based text node while preserving
 * the exact caret position.
 */
export function normalizeActiveEditableCellDOM(cell: HTMLElement): string {
  const currentText = readEditableCellText(cell);
  const hasNonTextWrapper = Array.from(cell.childNodes).some(node => {
    if (node.nodeType === Node.TEXT_NODE) return false;
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      return !(el.tagName === 'BR' && el.hasAttribute('data-nn-sentinel'));
    }
    return true;
  });

  const sentinelCount = cell.querySelectorAll('br[data-nn-sentinel="true"]').length;
  const needsTrailingSentinel = currentText.endsWith('\n');
  const needsNormalization =
    hasNonTextWrapper ||
    (needsTrailingSentinel && sentinelCount !== 1) ||
    (!needsTrailingSentinel && sentinelCount > 0);

  if (needsNormalization) {
    const offsets = getEditableCellSelectionOffsets(cell);
    setEditableCellText(cell, currentText);
    if (offsets) {
      restoreEditableCellSelectionOffsets(cell, offsets.start, offsets.end);
    }
  }
  return currentText;
}

/**
 * Handles `Shift+Enter` inside a table cell: inserts `\n` (serialized as `<br>`)
 * and automatically continues `- `, `1. `, or `- [ ] ` lists (or exits an empty list marker).
 * Returns the updated editable text so the caller can sync & commit.
 */
export function applyTableCellShiftEnter(cell: HTMLElement): string {
  const rawText = readEditableCellText(cell);
  const offsets = getEditableCellSelectionOffsets(cell) || {
    start: rawText.length,
    end: rawText.length,
  };

  const lineStart = rawText.lastIndexOf('\n', Math.max(0, offsets.start - 1)) + 1;
  const nextNl = rawText.indexOf('\n', offsets.end);
  const lineEnd = nextNl === -1 ? rawText.length : nextNl;
  const beforeCursor = rawText.slice(lineStart, offsets.start);
  const afterCursor = rawText.slice(offsets.end, lineEnd);

  let nextText: string;
  let nextCaret: number;

  // Empty list marker on current line -> exit list cleanly
  if (
    offsets.start === offsets.end &&
    afterCursor.trim() === '' &&
    /^(\s*)(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s*$/.test(beforeCursor)
  ) {
    nextText = rawText.slice(0, lineStart) + rawText.slice(lineEnd);
    nextCaret = lineStart;
  } else {
    const taskPrefix = beforeCursor.match(/^(\s*)([-*+])\s+\[[ xX]\]\s+/);
    const bulletPrefix = !taskPrefix ? beforeCursor.match(/^(\s*)([-*+])\s+/) : null;
    const orderedPrefix =
      !taskPrefix && !bulletPrefix ? beforeCursor.match(/^(\s*)(\d+)([.)])\s+/) : null;

    let insert = '\n';
    if (taskPrefix) {
      insert = `\n${taskPrefix[1]}${taskPrefix[2]} [ ] `;
    } else if (bulletPrefix) {
      insert = `\n${bulletPrefix[1]}${bulletPrefix[2]} `;
    } else if (orderedPrefix) {
      const nextNum = (parseInt(orderedPrefix[2], 10) || 0) + 1;
      insert = `\n${orderedPrefix[1]}${nextNum}${orderedPrefix[3]} `;
    }

    nextText = rawText.slice(0, offsets.start) + insert + rawText.slice(offsets.end);
    nextCaret = offsets.start + insert.length;
  }

  setEditableCellText(cell, nextText);
  restoreEditableCellSelectionOffsets(cell, nextCaret, nextCaret);
  return nextText;
}

function classifyCellLines(cellMarkdown: string): ClassifiedCellLine[] {
  const lines = cellMarkdown.split(/<br\s*\/?>|\r?\n/gi);
  return lines.map((line, lineIndex) => {
    const taskM = line.match(/^(\s*)[-*+]\s+\[([ xX])\](?:\s+(.*)|)$/);
    if (taskM) {
      return {
        kind: 'task',
        checked: taskM[2].toLowerCase() === 'x',
        content: taskM[3] ?? '',
        lineIndex,
      };
    }
    const bulletM = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bulletM) {
      return {
        kind: 'bullet',
        content: bulletM[2] ?? '',
        lineIndex,
      };
    }
    const orderedM = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (orderedM) {
      return {
        kind: 'ordered',
        markerNum: Math.max(1, parseInt(orderedM[2], 10) || 1),
        content: orderedM[3] ?? '',
        lineIndex,
      };
    }
    return {
      kind: 'plain',
      content: line,
      lineIndex,
    };
  });
}

function sanitizeHref(rawHref: string): string | null {
  const trimmed = (rawHref || '').trim();
  if (!trimmed) return null;
  if (SAFE_EXTERNAL_URL_RE.test(trimmed)) return trimmed;
  if (/^www\./i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

function unescapeCellInlineText(text: string): string {
  return text.replace(/\\([\\|`*_~[\]()])/g, '$1');
}

function findMatchingBacktickEnd(str: string, start: number): number {
  for (let i = start + 1; i < str.length; i++) {
    if (str[i] === '`') return i;
  }
  return -1;
}

function findClosingDelimiter(str: string, start: number, delim: string): number {
  let i = start;
  while (i < str.length) {
    if (str[i] === '\\' && i + 1 < str.length) {
      i += 2;
      continue;
    }
    if (str.startsWith(delim, i)) {
      if (i > start) return i;
    }
    i++;
  }
  return -1;
}

function parseMarkdownLinkAt(
  str: string,
  start: number
): { label: string; url: string; endIndex: number } | null {
  if (str[start] !== '[') return null;
  // Ignore image syntax ![alt](src)
  if (start > 0 && str[start - 1] === '!') return null;

  let i = start + 1;
  let depth = 1;
  while (i < str.length && depth > 0) {
    if (str[i] === '\\' && i + 1 < str.length) {
      i += 2;
      continue;
    }
    if (str[i] === '[') depth++;
    else if (str[i] === ']') depth--;
    i++;
  }
  if (depth !== 0) return null;
  const labelEnd = i - 1;
  if (str[i] !== '(') return null;

  let j = i + 1;
  let parenDepth = 1;
  while (j < str.length && parenDepth > 0) {
    if (str[j] === '\\' && j + 1 < str.length) {
      j += 2;
      continue;
    }
    if (str[j] === '(') parenDepth++;
    else if (str[j] === ')') parenDepth--;
    j++;
  }
  if (parenDepth !== 0) return null;
  const rawUrl = str.slice(i + 1, j - 1).trim();
  if (!rawUrl) return null;

  // Strip optional link title: url "title"
  const spaceTitleMatch = rawUrl.match(/^(\S+)(?:\s+["'][^"']*["'])?$/);
  const cleanUrl = (spaceTitleMatch ? spaceTitleMatch[1] : rawUrl).replace(/^<|>$/g, '');
  const label = str.slice(start + 1, labelEnd);
  if (!label) return null;

  return { label, url: cleanUrl, endIndex: j };
}

/**
 * Appends safe DOM nodes for inline Markdown formatting inside table cells:
 * `code`, **bold**, *italic*, ***bold+italic***, ~~strikethrough~~, ==highlight==,
 * [[wikilink]], and clickable [label](url) links (Ctrl+Click).
 */
export function appendInlineMarkdownNodes(
  parent: HTMLElement,
  text: string,
  options: RenderTableCellOptions
): void {
  if (!text) return;
  let cursor = 0;
  let plainBuf = '';

  const flushPlain = () => {
    if (plainBuf) {
      parent.appendChild(document.createTextNode(unescapeCellInlineText(plainBuf)));
      plainBuf = '';
    }
  };

  while (cursor < text.length) {
    const ch = text[cursor];

    // Escaped character (e.g., \| or \*)
    if (ch === '\\' && cursor + 1 < text.length && /[\\|`*_~[\]()=]/.test(text[cursor + 1])) {
      plainBuf += text[cursor + 1];
      cursor += 2;
      continue;
    }

    // Inline code (`...`)
    if (ch === '`') {
      const endIdx = findMatchingBacktickEnd(text, cursor);
      if (endIdx > cursor + 1) {
        flushPlain();
        const codeEl = document.createElement('code');
        codeEl.className = 'cm-nn-cell-code';
        codeEl.textContent = text.slice(cursor + 1, endIdx).replace(/\\\|/g, '|');
        parent.appendChild(codeEl);
        cursor = endIdx + 1;
        continue;
      }
    }

    // WikiLink ([[Title]] or [[Title|Alias]])
    if (text.startsWith('[[', cursor)) {
      const endIdx = text.indexOf(']]', cursor + 2);
      if (endIdx > cursor + 2) {
        const inner = text.slice(cursor + 2, endIdx);
        const parts = inner.split('|');
        const label = (parts[1] ?? parts[0]).trim();
        flushPlain();
        const span = document.createElement('span');
        span.className = 'cm-nn-cell-wikilink';
        span.textContent = label;
        parent.appendChild(span);
        cursor = endIdx + 2;
        continue;
      }
    }

    // Markdown link [label](url)
    if (ch === '[') {
      const parsedLink = parseMarkdownLinkAt(text, cursor);
      if (parsedLink) {
        const safeUrl = sanitizeHref(parsedLink.url);
        if (safeUrl) {
          flushPlain();
          const anchor = document.createElement('a');
          anchor.className = 'cm-nn-cell-link';
          anchor.href = safeUrl;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.title = `Ctrl+Click to open ${safeUrl}`;
          anchor.addEventListener('mousedown', e => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              e.stopPropagation();
            }
          });
          anchor.addEventListener('click', e => {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) {
              e.stopPropagation();
              if (options.onOpenExternalLink) {
                options.onOpenExternalLink(safeUrl);
              } else {
                void openExternalUrl(safeUrl);
              }
            }
          });
          appendInlineMarkdownNodes(anchor, parsedLink.label, options);
          parent.appendChild(anchor);
          cursor = parsedLink.endIndex;
          continue;
        }
      }
    }

    // Bold + Italic (***...***)
    if (text.startsWith('***', cursor)) {
      const endIdx = findClosingDelimiter(text, cursor + 3, '***');
      if (endIdx !== -1) {
        flushPlain();
        const strong = document.createElement('strong');
        strong.className = 'cm-nn-cell-strong';
        const em = document.createElement('em');
        em.className = 'cm-nn-cell-em';
        appendInlineMarkdownNodes(em, text.slice(cursor + 3, endIdx), options);
        strong.appendChild(em);
        parent.appendChild(strong);
        cursor = endIdx + 3;
        continue;
      }
    }

    // Bold (**...**)
    if (text.startsWith('**', cursor)) {
      const endIdx = findClosingDelimiter(text, cursor + 2, '**');
      if (endIdx !== -1) {
        flushPlain();
        const strong = document.createElement('strong');
        strong.className = 'cm-nn-cell-strong';
        appendInlineMarkdownNodes(strong, text.slice(cursor + 2, endIdx), options);
        parent.appendChild(strong);
        cursor = endIdx + 2;
        continue;
      }
    }

    // Italic (*...*)
    if (ch === '*' && text[cursor + 1] !== '*') {
      const endIdx = findClosingDelimiter(text, cursor + 1, '*');
      if (endIdx !== -1 && text[endIdx + 1] !== '*') {
        flushPlain();
        const em = document.createElement('em');
        em.className = 'cm-nn-cell-em';
        appendInlineMarkdownNodes(em, text.slice(cursor + 1, endIdx), options);
        parent.appendChild(em);
        cursor = endIdx + 1;
        continue;
      }
    }

    // Strikethrough (~~...~~)
    if (text.startsWith('~~', cursor)) {
      const endIdx = findClosingDelimiter(text, cursor + 2, '~~');
      if (endIdx !== -1) {
        flushPlain();
        const del = document.createElement('del');
        del.className = 'cm-nn-cell-strike';
        appendInlineMarkdownNodes(del, text.slice(cursor + 2, endIdx), options);
        parent.appendChild(del);
        cursor = endIdx + 2;
        continue;
      }
    }

    // Highlight (==...==)
    if (text.startsWith('==', cursor)) {
      const endIdx = findClosingDelimiter(text, cursor + 2, '==');
      if (endIdx !== -1) {
        flushPlain();
        const mark = document.createElement('mark');
        mark.className = 'cm-nn-cell-highlight';
        appendInlineMarkdownNodes(mark, text.slice(cursor + 2, endIdx), options);
        parent.appendChild(mark);
        cursor = endIdx + 2;
        continue;
      }
    }

    plainBuf += ch;
    cursor++;
  }

  flushPlain();
}

/**
 * Renders rich Markdown formatting, bullet lists, numbered lists, and interactive
 * clickable checkboxes inside an unfocused table cell element.
 */
export function renderTableCellMarkdownDOM(
  cell: HTMLElement,
  cellMarkdown: string,
  options: RenderTableCellOptions = {}
): void {
  cell.dataset.rawCellValue = cellMarkdown;
  if (!cellMarkdown) {
    delete cell.dataset.rendered;
    cell.replaceChildren();
    return;
  }

  cell.dataset.rendered = 'true';
  cell.replaceChildren();

  const classified = classifyCellLines(cellMarkdown);
  const hasAnyList = classified.some(item => item.kind !== 'plain');

  if (!hasAnyList) {
    for (let i = 0; i < classified.length; i++) {
      appendInlineMarkdownNodes(cell, classified[i].content, options);
      if (i < classified.length - 1) {
        cell.appendChild(document.createElement('br'));
      }
    }
    return;
  }

  let idx = 0;
  while (idx < classified.length) {
    const item = classified[idx];
    if (item.kind === 'task') {
      const ul = document.createElement('ul');
      ul.className = 'cm-nn-cell-list cm-nn-cell-tasks';
      while (idx < classified.length && classified[idx].kind === 'task') {
        const cur = classified[idx] as Extract<ClassifiedCellLine, { kind: 'task' }>;
        const li = document.createElement('li');
        li.className = 'cm-nn-cell-task-item';

        const checkboxBtn = document.createElement('button');
        checkboxBtn.type = 'button';
        checkboxBtn.className = 'cm-nn-cell-checkbox';
        checkboxBtn.setAttribute('data-checked', cur.checked ? 'true' : 'false');
        checkboxBtn.setAttribute(
          'aria-label',
          cur.checked ? 'Mark cell task incomplete' : 'Mark cell task complete'
        );
        if (options.readOnly) {
          checkboxBtn.disabled = true;
        }
        checkboxBtn.innerHTML = cur.checked
          ? '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
          : '';
        checkboxBtn.addEventListener('mousedown', e => {
          e.preventDefault();
          e.stopPropagation();
        });
        checkboxBtn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          if (options.readOnly) return;
          options.onToggleCheckbox?.(cur.lineIndex);
        });

        const textSpan = document.createElement('span');
        textSpan.className = cur.checked
          ? 'cm-nn-cell-task-text cm-nn-cell-task-done'
          : 'cm-nn-cell-task-text';
        appendInlineMarkdownNodes(textSpan, cur.content, options);

        li.appendChild(checkboxBtn);
        li.appendChild(textSpan);
        ul.appendChild(li);
        idx++;
      }
      cell.appendChild(ul);
    } else if (item.kind === 'bullet') {
      const ul = document.createElement('ul');
      ul.className = 'cm-nn-cell-list cm-nn-cell-bullets';
      while (idx < classified.length && classified[idx].kind === 'bullet') {
        const cur = classified[idx] as Extract<ClassifiedCellLine, { kind: 'bullet' }>;
        const li = document.createElement('li');
        appendInlineMarkdownNodes(li, cur.content, options);
        ul.appendChild(li);
        idx++;
      }
      cell.appendChild(ul);
    } else if (item.kind === 'ordered') {
      const ol = document.createElement('ol');
      ol.className = 'cm-nn-cell-list cm-nn-cell-ordered';
      ol.start = item.markerNum;
      while (idx < classified.length && classified[idx].kind === 'ordered') {
        const cur = classified[idx] as Extract<ClassifiedCellLine, { kind: 'ordered' }>;
        const li = document.createElement('li');
        appendInlineMarkdownNodes(li, cur.content, options);
        ol.appendChild(li);
        idx++;
      }
      cell.appendChild(ol);
    } else {
      const lineGroup = document.createElement('div');
      lineGroup.className = 'cm-nn-cell-plain-block';
      while (idx < classified.length && classified[idx].kind === 'plain') {
        const cur = classified[idx];
        appendInlineMarkdownNodes(lineGroup, cur.content, options);
        if (idx + 1 < classified.length && classified[idx + 1].kind === 'plain') {
          lineGroup.appendChild(document.createElement('br'));
        }
        idx++;
      }
      cell.appendChild(lineGroup);
    }
  }
}
