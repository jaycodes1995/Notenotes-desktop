export interface ClipboardPasteInput {
  html: string;
  plain: string;
  forcePlainText?: boolean;
}

export interface ClipboardPasteResult {
  handled: boolean;
  text: string;
}

const RICH_HTML_TAG_REGEX =
  /<(table|thead|tbody|tfoot|tr|th|td|h[1-6]|ul|ol|li|pre|blockquote|strong|b|em|i|del|s|strike|mark|a|hr)\b/i;

const RICH_INLINE_STYLE_REGEX =
  /font-weight\s*:\s*(bold|[6-9]00)|font-style\s*:\s*italic|text-decoration[^;]*line-through/i;

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function escapeMarkdownTableCell(cell: string): string {
  // Collapse internal line breaks into <br> so GFM table rows never break
  const lines = cell
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(part => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (lines.length === 0) return '';
  return lines.join('<br>').replace(/(?<!\\)\|/g, '\\|');
}

function formatGfmTable(rawRows: string[][]): string {
  const nonEmptyRows = rawRows.filter(row => row.some(cell => cell.trim() !== ''));
  if (nonEmptyRows.length === 0) return '';

  const maxCols = Math.max(1, ...nonEmptyRows.map(row => row.length));
  const normalizeRow = (row: string[]): string[] => {
    const padded = Array.from({ length: maxCols }, (_, idx) => escapeMarkdownTableCell(row[idx] ?? ''));
    return padded;
  };

  const headerRow = normalizeRow(nonEmptyRows[0]);
  const separatorRow = Array.from({ length: maxCols }, () => '---');
  const bodyRows = nonEmptyRows.slice(1).map(normalizeRow);

  const lines = [
    `| ${headerRow.join(' | ')} |`,
    `| ${separatorRow.join(' | ')} |`,
    ...bodyRows.map(r => `| ${r.join(' | ')} |`),
  ];

  return lines.join('\n');
}

export function tryConvertTsvToMarkdownTable(plain: string): string | null {
  const normalized = normalizeLineEndings(plain).replace(/\n+$/, '');
  if (!normalized || !normalized.includes('\t')) return null;

  const lines = normalized.split('\n');
  if (lines.length < 2) return null;

  const nonEmptyLines = lines.filter(line => line.trim().length > 0);
  if (nonEmptyLines.length < 2) return null;

  const parsedRows = nonEmptyLines.map(line => line.split('\t'));
  const hasTabsEverywhere = parsedRows.every(cells => cells.length >= 2);
  if (!hasTabsEverywhere) return null;

  const colCounts = parsedRows.map(cells => cells.length);
  const maxCols = Math.max(...colCounts);
  if (maxCols < 2) return null;

  // Reject prose paragraphs that just happen to contain random leading tabs
  const consistentEnough = parsedRows.every(cells => cells.length >= Math.max(2, maxCols - 2));
  if (!consistentEnough) return null;

  return formatGfmTable(parsedRows);
}

function looksLikeRawMarkdown(plain: string): boolean {
  const normalized = normalizeLineEndings(plain).trim();
  if (!normalized) return false;
  const patterns = [
    /^#{1,6}\s+\S/m,
    /^\s*[-*+]\s+\[[ xX]\]\s+/m,
    /^\s*[-*+]\s+\S/m,
    /^\s*\d+\.\s+\S/m,
    /^>\s+\S/m,
    /```[\s\S]*```/,
    /^\s*\|.+\|\s*\n\s*\|[\s:|-]+\|/m,
    /\[[^\]]+\]\([^)]+\)/,
    /!\[[^\]]*\]\([^)]+\)/,
    /(\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`)/,
  ];
  return patterns.some(rx => rx.test(normalized));
}

function wrapInlineMarker(content: string, marker: string): string {
  if (!content) return '';
  const leadingMatch = /^\s*/.exec(content);
  const trailingMatch = /\s*$/.exec(content);
  const leading = leadingMatch ? leadingMatch[0] : '';
  const trailing = trailingMatch ? trailingMatch[0] : '';
  const core = content.slice(leading.length, content.length - trailing.length);
  if (!core) return content;
  if (core.startsWith(marker) && core.endsWith(marker) && core.length > marker.length * 2) {
    return content;
  }
  return `${leading}${marker}${core}${marker}${trailing}`;
}

function escapeInlineBackticks(code: string): string {
  const cleaned = code.replace(/\r\n?/g, '\n').replace(/\n+/g, ' ');
  if (!cleaned) return '';
  if (!cleaned.includes('`')) return `\`${cleaned}\``;
  const maxRun = Math.max(...(cleaned.match(/`+/g) || ['`']).map(m => m.length));
  const fence = '`'.repeat(maxRun + 1);
  return `${fence} ${cleaned} ${fence}`;
}

function extractPreText(preEl: HTMLElement): string {
  const clone = preEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
  return normalizeLineEndings(clone.textContent || '').replace(/^\n+|\n+$/g, '');
}

function detectCodeLanguage(preEl: HTMLElement): string {
  const codeEl = preEl.querySelector('code');
  const candidates = [codeEl?.className || '', preEl.className || ''];
  for (const cls of candidates) {
    const match = /\b(?:language|lang)-([a-zA-Z0-9_+-]+)\b/.exec(cls);
    if (match?.[1]) return match[1].toLowerCase();
  }
  const dataLang = codeEl?.getAttribute('data-language') || preEl.getAttribute('data-language') || '';
  return dataLang.trim().toLowerCase();
}

function isSafeMarkdownUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/^javascript:/i.test(trimmed) || /^vbscript:/i.test(trimmed)) return false;
  return true;
}

interface ConvertContext {
  listDepth: number;
  inTableCell: boolean;
  inHeading: boolean;
}

function convertChildren(node: Node, ctx: ConvertContext): string {
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    out += convertNode(child, ctx);
  }
  return out;
}

function convertListElement(listEl: HTMLElement, ordered: boolean, ctx: ConvertContext): string {
  const indent = '  '.repeat(ctx.listDepth);
  const startAttr = ordered ? Number(listEl.getAttribute('start')) : 1;
  let counter = Number.isFinite(startAttr) && startAttr > 0 ? Math.floor(startAttr) : 1;
  const lines: string[] = [];

  for (const child of Array.from(listEl.children)) {
    const tag = child.tagName.toLowerCase();
    if (tag !== 'li') {
      if (tag === 'ul' || tag === 'ol') {
        const nested = convertListElement(child as HTMLElement, tag === 'ol', {
          ...ctx,
          listDepth: ctx.listDepth + 1,
        });
        if (nested) lines.push(nested);
      }
      continue;
    }

    const liEl = child as HTMLElement;
    const directCheckbox = Array.from(liEl.children).find(
      c => c.tagName.toLowerCase() === 'input' && c.getAttribute('type')?.toLowerCase() === 'checkbox'
    ) as HTMLInputElement | undefined;
    const nestedCheckbox =
      directCheckbox ||
      (liEl.querySelector(':scope > p > input[type="checkbox"]') as HTMLInputElement | null);

    let bullet = ordered ? `${counter++}. ` : '- ';
    if (nestedCheckbox) {
      const checked = nestedCheckbox.checked || nestedCheckbox.hasAttribute('checked');
      bullet = checked ? '- [x] ' : '- [ ] ';
    }

    const inlineParts: string[] = [];
    const nestedLists: string[] = [];

    for (const liChild of Array.from(liEl.childNodes)) {
      if (liChild.nodeType === Node.ELEMENT_NODE) {
        const el = liChild as HTMLElement;
        const cTag = el.tagName.toLowerCase();
        if (cTag === 'ul' || cTag === 'ol') {
          const sub = convertListElement(el, cTag === 'ol', {
            ...ctx,
            listDepth: ctx.listDepth + 1,
          });
          if (sub) nestedLists.push(sub);
          continue;
        }
        if (el === nestedCheckbox) continue;
      }
      inlineParts.push(
        convertNode(liChild, {
          ...ctx,
          listDepth: ctx.listDepth + 1,
        })
      );
    }

    const itemText = inlineParts
      .join('')
      .replace(/\n{2,}/g, '\n')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
      .join(' ');

    if (itemText || nestedLists.length > 0) {
      lines.push(`${indent}${bullet}${itemText}`.trimEnd());
      lines.push(...nestedLists);
    }
  }

  if (lines.length === 0) return '';
  if (ctx.listDepth === 0 && !ctx.inTableCell) {
    return `\n\n${lines.join('\n')}\n\n`;
  }
  return lines.join('\n');
}

function convertTableCellElement(cellEl: HTMLElement): string {
  const raw = convertChildren(cellEl, {
    listDepth: 0,
    inTableCell: true,
    inHeading: false,
  });
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function convertTableElement(tableEl: HTMLElement): string {
  const allRows = Array.from(tableEl.querySelectorAll('tr')).filter(
    tr => tr.closest('table') === tableEl
  );
  if (allRows.length === 0) return '';

  const theadRows = allRows.filter(tr => tr.parentElement?.tagName.toLowerCase() === 'thead');
  const otherRows = allRows.filter(tr => tr.parentElement?.tagName.toLowerCase() !== 'thead');
  const orderedRows = theadRows.length > 0 ? [...theadRows, ...otherRows] : allRows;

  const extractedRows: string[][] = [];
  for (const tr of orderedRows) {
    const cells = Array.from(tr.children).filter(el => {
      const t = el.tagName.toLowerCase();
      return t === 'th' || t === 'td';
    }) as HTMLElement[];
    if (cells.length === 0) continue;

    const rowValues: string[] = [];
    for (const cell of cells) {
      const text = convertTableCellElement(cell);
      rowValues.push(text);
      const colspan = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1);
      for (let i = 1; i < colspan; i++) {
        rowValues.push('');
      }
    }
    extractedRows.push(rowValues);
  }

  const formatted = formatGfmTable(extractedRows);
  return formatted ? `\n\n${formatted}\n\n` : '';
}

function convertNode(node: Node, ctx: ConvertContext): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = (node.textContent || '').replace(/\u00a0/g, ' ');
    // Collapse HTML source formatting newlines/indentation outside <pre>
    return raw.replace(/[\r\n\t]+/g, ' ');
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return '';
  }

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (
    tag === 'style' ||
    tag === 'script' ||
    tag === 'noscript' ||
    tag === 'meta' ||
    tag === 'link' ||
    tag === 'template' ||
    tag === 'head' ||
    tag === 'svg'
  ) {
    return '';
  }

  if (tag === 'input' && el.getAttribute('type')?.toLowerCase() === 'checkbox') {
    const checked = (el as HTMLInputElement).checked || el.hasAttribute('checked');
    return checked ? '[x] ' : '[ ] ';
  }

  if (tag === 'br') {
    return ctx.inTableCell ? '\n' : '\n';
  }

  if (tag === 'hr') {
    return ctx.inTableCell ? ' --- ' : '\n\n---\n\n';
  }

  if (tag === 'table') {
    return convertTableElement(el);
  }

  if (tag === 'pre') {
    const codeText = extractPreText(el);
    if (!codeText) return '';
    if (ctx.inTableCell) {
      return escapeInlineBackticks(codeText);
    }
    const lang = detectCodeLanguage(el);
    const maxFence = Math.max(
      3,
      ...(codeText.match(/`{3,}/g) || []).map(f => f.length + 1)
    );
    const fence = '`'.repeat(maxFence);
    return `\n\n${fence}${lang}\n${codeText}\n${fence}\n\n`;
  }

  if (tag === 'code' || tag === 'kbd' || tag === 'samp') {
    if (el.closest('pre')) {
      return el.textContent || '';
    }
    return escapeInlineBackticks(el.textContent || '');
  }

  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const inner = convertChildren(el, { ...ctx, inHeading: true })
      .replace(/\s+/g, ' ')
      .trim();
    if (!inner) return '';
    if (ctx.inTableCell) return wrapInlineMarker(inner, '**');
    return `\n\n${'#'.repeat(level)} ${inner}\n\n`;
  }

  if (tag === 'blockquote') {
    const inner = convertChildren(el, ctx)
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!inner) return '';
    if (ctx.inTableCell) return inner;
    const quoted = inner
      .split('\n')
      .map(line => (line.trim() ? `> ${line}` : '>'))
      .join('\n');
    return `\n\n${quoted}\n\n`;
  }

  if (tag === 'ul' || tag === 'ol') {
    return convertListElement(el, tag === 'ol', ctx);
  }

  if (tag === 'strong' || tag === 'b') {
    const inner = convertChildren(el, ctx);
    if (ctx.inHeading) return inner;
    return wrapInlineMarker(inner, '**');
  }

  if (tag === 'em' || tag === 'i') {
    const inner = convertChildren(el, ctx);
    return wrapInlineMarker(inner, '*');
  }

  if (tag === 'del' || tag === 's' || tag === 'strike') {
    const inner = convertChildren(el, ctx);
    return wrapInlineMarker(inner, '~~');
  }

  if (tag === 'mark') {
    const inner = convertChildren(el, ctx);
    return wrapInlineMarker(inner, '==');
  }

  if (tag === 'a') {
    const href = (el.getAttribute('href') || '').trim();
    const label = convertChildren(el, ctx).replace(/\s+/g, ' ').trim();
    if (!label && !href) return '';
    if (!href || !isSafeMarkdownUrl(href)) return label;
    if (!label) return href;
    // Escape parentheses inside Markdown link destination
    const safeHref = href.replace(/\(/g, '%28').replace(/\)/g, '%29');
    return `[${label}](${safeHref})`;
  }

  if (tag === 'img') {
    const src = (el.getAttribute('src') || '').trim();
    if (!src || !isSafeMarkdownUrl(src)) return '';
    const alt = (el.getAttribute('alt') || '').replace(/[\[\]\r\n]/g, ' ').trim();
    return `![${alt}](${src})`;
  }

  if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'header' || tag === 'footer') {
    const inner = convertChildren(el, ctx);
    if (!inner.trim()) return '';
    let result = inner;
    const style = el.getAttribute('style') || '';
    if (style && RICH_INLINE_STYLE_REGEX.test(style)) {
      if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) {
        result = wrapInlineMarker(result, '**');
      }
      if (/font-style\s*:\s*italic/i.test(style)) {
        result = wrapInlineMarker(result, '*');
      }
      if (/text-decoration[^;]*line-through/i.test(style)) {
        result = wrapInlineMarker(result, '~~');
      }
    }
    if (ctx.inTableCell) {
      return `${result.trim()}\n`;
    }
    return `\n\n${result.trim()}\n\n`;
  }

  if (tag === 'span') {
    let inner = convertChildren(el, ctx);
    const style = el.getAttribute('style') || '';
    if (style && !ctx.inHeading) {
      if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) {
        inner = wrapInlineMarker(inner, '**');
      }
      if (/font-style\s*:\s*italic/i.test(style)) {
        inner = wrapInlineMarker(inner, '*');
      }
      if (/text-decoration[^;]*line-through/i.test(style)) {
        inner = wrapInlineMarker(inner, '~~');
      }
    }
    return inner;
  }

  return convertChildren(el, ctx);
}

function hasSemanticRichHtml(html: string): boolean {
  return RICH_HTML_TAG_REGEX.test(html) || RICH_INLINE_STYLE_REGEX.test(html);
}

export function convertHtmlStringToMarkdown(html: string): string {
  if (!html || typeof DOMParser === 'undefined') return '';
  const cleanedHtml = html
    .replace(/<!--StartFragment-->/gi, '')
    .replace(/<!--EndFragment-->/gi, '');

  const doc = new DOMParser().parseFromString(cleanedHtml, 'text/html');
  if (!doc || !doc.body) return '';

  const raw = convertChildren(doc.body, {
    listDepth: 0,
    inTableCell: false,
    inHeading: false,
  });

  return raw
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function convertClipboardToMarkdown({
  html,
  plain,
  forcePlainText = false,
}: ClipboardPasteInput): ClipboardPasteResult {
  const normalizedPlain = normalizeLineEndings(plain || '');

  // Explicit Ctrl+Shift+V / Cmd+Shift+V override: paste clean unformatted plain text
  if (forcePlainText) {
    if (!normalizedPlain) return { handled: false, text: '' };
    return { handled: true, text: normalizedPlain };
  }

  const trimmedHtml = (html || '').trim();
  const hasHtmlTable = /<table\b/i.test(trimmedHtml);
  const hasRichStructure = trimmedHtml ? hasSemanticRichHtml(trimmedHtml) : false;

  // If HTML has rich structure (tables, headings, lists, links, emphasis, code blocks, etc.):
  // Note: If plain text already contains raw GFM Markdown AND HTML has NO table and NO rich semantic markup
  // (e.g. VS Code / terminal copying raw Markdown inside <pre>/<span> wrappers), pass raw Markdown through cleanly.
  if (trimmedHtml && hasRichStructure) {
    const isCodeEditorWrapperOnly =
      !hasHtmlTable &&
      !/<(h[1-6]|ul|ol|li|blockquote|strong|b|em|i|del|s|strike|mark|a|hr)\b/i.test(trimmedHtml) &&
      looksLikeRawMarkdown(normalizedPlain);

    if (isCodeEditorWrapperOnly) {
      return { handled: true, text: normalizedPlain };
    }

    const converted = convertHtmlStringToMarkdown(trimmedHtml);
    if (converted) {
      return { handled: true, text: converted };
    }
  }

  // Raw Markdown passthrough when clipboard HTML is just basic <span>/<div>/<pre> styling
  if (normalizedPlain && looksLikeRawMarkdown(normalizedPlain)) {
    return { handled: true, text: normalizedPlain };
  }

  // Tab-separated values (spreadsheets, terminals) -> GFM Markdown table
  const tsvTable = tryConvertTsvToMarkdownTable(normalizedPlain);
  if (tsvTable) {
    return { handled: true, text: tsvTable };
  }

  return { handled: false, text: normalizedPlain };
}
