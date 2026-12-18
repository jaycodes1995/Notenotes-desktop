import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { Extension, Range, StateEffect, StateField, Text } from '@codemirror/state';
import {
  extractImageIdFromUri,
  getCachedImageObjectUrl,
  resolveImageUrl,
} from '../storage/imageStore';
import {
  applyTableCellShiftEnter,
  decodeTableCellToEditable,
  encodeEditableToTableCellMarkdown,
  getEditableCellSelectionOffsets,
  normalizeActiveEditableCellDOM,
  readEditableCellText,
  renderTableCellMarkdownDOM,
  restoreEditableCellSelectionOffsets,
  serializeTableCellValue,
  setEditableCellText,
  toggleTableCellTaskLine,
} from './tableCellMarkdown';

export type TableAlign = 'left' | 'center' | 'right';

export interface ParsedMarkdownTable {
  from: number;
  to: number;
  headers: string[];
  alignments: TableAlign[];
  rows: string[][];
}

interface TableFieldState {
  rawRange: { from: number; to: number } | null;
  tables: ParsedMarkdownTable[];
  decorations: DecorationSet;
}

export const setRawTableEffect = StateEffect.define<{ from: number; to: number } | null>();

function splitTableRow(lineText: string): string[] {
  let trimmed = lineText.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparatorLine(lineText: string): boolean {
  const trimmed = lineText.trim();
  if (!trimmed || !trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every(cell => /^:?-{2,}:?$/.test(cell.trim()));
}

function isTableRowLine(lineText: string): boolean {
  const trimmed = lineText.trim();
  if (!trimmed || !trimmed.includes('|')) return false;
  if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) return false;
  if (/^#{1,6}\s/.test(trimmed)) return false;
  if (trimmed.startsWith('>')) return false;
  // Ensure there is at least one unescaped pipe
  return /(^|[^\\])\|/.test(trimmed);
}

function parseAlignments(sepLine: string, colCount: number): TableAlign[] {
  const cells = splitTableRow(sepLine);
  return Array.from({ length: colCount }, (_, i) => {
    const c = (cells[i] || '---').trim();
    const startsColon = c.startsWith(':');
    const endsColon = c.endsWith(':');
    if (startsColon && endsColon) return 'center';
    if (endsColon) return 'right';
    return 'left';
  });
}

function escapeTableCell(value: string): string {
  return serializeTableCellValue(value);
}

export function serializeGfmTable(
  headers: string[],
  alignments: TableAlign[],
  rows: string[][]
): string {
  const colCount = Math.max(1, headers.length);
  const normHeaders = Array.from({ length: colCount }, (_, i) => escapeTableCell(headers[i] ?? ''));
  const normAligns = Array.from({ length: colCount }, (_, i) => alignments[i] || 'left');

  const headerLine = `| ${normHeaders.join(' | ')} |`;
  const sepLine = `| ${normAligns
    .map(a => (a === 'center' ? ':---:' : a === 'right' ? '---:' : ':---'))
    .join(' | ')} |`;
  const bodyLines = rows.map(row => {
    const normRow = Array.from({ length: colCount }, (_, i) => escapeTableCell(row[i] ?? ''));
    return `| ${normRow.join(' | ')} |`;
  });

  return [headerLine, sepLine, ...bodyLines].join('\n');
}

function findAllMarkdownTables(doc: Text): ParsedMarkdownTable[] {
  const tables: ParsedMarkdownTable[] = [];
  let inFence = false;
  let ln = 1;

  while (ln <= doc.lines) {
    const line = doc.line(ln);
    const trimmed = line.text.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      ln++;
      continue;
    }

    if (
      !inFence &&
      ln + 1 <= doc.lines &&
      isTableRowLine(line.text) &&
      isTableSeparatorLine(doc.line(ln + 1).text)
    ) {
      const sepLine = doc.line(ln + 1);
      const rawHeaders = splitTableRow(line.text);
      const rawSep = splitTableRow(sepLine.text);
      const colCount = Math.max(1, rawHeaders.length, rawSep.length);
      const alignments = parseAlignments(sepLine.text, colCount);

      const headers = Array.from({ length: colCount }, (_, i) => rawHeaders[i] ?? '');
      const rows: string[][] = [];

      let endLine = ln + 1;
      let cursorLn = ln + 2;
      while (cursorLn <= doc.lines) {
        const bodyLine = doc.line(cursorLn);
        const bodyTrimmed = bodyLine.text.trim();
        if (bodyTrimmed.startsWith('```') || bodyTrimmed.startsWith('~~~')) break;
        if (!isTableRowLine(bodyLine.text)) break;
        const parsedRow = splitTableRow(bodyLine.text);
        rows.push(Array.from({ length: colCount }, (_, i) => parsedRow[i] ?? ''));
        endLine = cursorLn;
        cursorLn++;
      }

      tables.push({
        from: line.from,
        to: doc.line(endLine).to,
        headers,
        alignments,
        rows,
      });

      ln = endLine + 1;
      continue;
    }

    ln++;
  }

  return tables;
}

const DEFAULT_TABLE_HEADER_RE = /^(?:Header|Column|Col|Title)\s*\d*$/i;
const TABLE_IDLE_COMMIT_MS = 850;

function getDefaultHeaderLabel(colIndex: number): string {
  return `Header ${colIndex + 1}`;
}

function isDefaultHeaderLabel(value: string): boolean {
  const trimmed = (value || '').trim();
  return trimmed.length === 0 || DEFAULT_TABLE_HEADER_RE.test(trimmed);
}

function getHeaderCellRenderState(
  rawValue: string,
  colIndex: number,
  existingPlaceholder?: string | null
): { domText: string; placeholder: string; isDefault: boolean } {
  const trimmed = (rawValue || '').trim();
  const fallbackPlaceholder = (existingPlaceholder || '').trim() || getDefaultHeaderLabel(colIndex);
  if (trimmed.length === 0) {
    return {
      domText: '',
      placeholder: fallbackPlaceholder,
      isDefault: true,
    };
  }
  if (DEFAULT_TABLE_HEADER_RE.test(trimmed)) {
    return {
      domText: '',
      placeholder: trimmed,
      isDefault: true,
    };
  }
  return {
    domText: rawValue,
    placeholder: fallbackPlaceholder,
    isDefault: false,
  };
}

function getHeaderPlaceholderLabel(cell: HTMLElement, colIndex: number): string {
  return (cell.getAttribute('data-placeholder') || '').trim() || getDefaultHeaderLabel(colIndex);
}

function clearEmptyContentEditableNodes(cell: HTMLElement) {
  if (cell.dataset.rendered === 'true') return;
  if (readEditableCellText(cell) === '' && cell.childNodes.length > 0) {
    cell.replaceChildren();
  }
}

function getCellSelectionOffsets(cell: HTMLElement): { start: number; end: number } | null {
  return getEditableCellSelectionOffsets(cell);
}

function restoreCellSelectionOffsets(cell: HTMLElement, start: number, end: number) {
  restoreEditableCellSelectionOffsets(cell, start, end);
}

interface TableWidgetCtx {
  view: EditorView;
  from: number;
  to: number;
  headers: string[];
  headerPlaceholders: string[];
  customEditedHeaderCols: Set<number>;
  alignments: TableAlign[];
  rows: string[][];
  activeRow: number; // -1 for header, >=0 for body row
  activeCol: number;
  pendingFocus: { row: number; col: number; start?: number; end?: number } | null;
  tableHost: HTMLDivElement;
  toolbarEl: HTMLDivElement;
  isComposing: boolean;
  commitTimer?: ReturnType<typeof setTimeout> | null;
  pendingCommit?: {
    headers: string[];
    alignments: TableAlign[];
    rows: string[][];
  } | null;
  destroyed?: boolean;
}

export function flushActiveTableWidgets(root?: HTMLElement | null) {
  if (typeof document === 'undefined') return;
  const scope = root || document;
  const widgets = scope.querySelectorAll<HTMLElement>('.cm-nn-table-widget');
  widgets.forEach(widgetEl => {
    const flushFn = (widgetEl as unknown as { __nnFlushTable?: () => void }).__nnFlushTable;
    if (flushFn) {
      try {
        flushFn();
      } catch {
        // Ignore teardown flush errors
      }
    }
  });
}

class InteractiveTableWidget extends WidgetType {
  readonly signature: string;

  constructor(readonly table: ParsedMarkdownTable) {
    super();
    this.signature = serializeGfmTable(table.headers, table.alignments, table.rows);
  }

  eq(other: InteractiveTableWidget): boolean {
    return (
      other.table.from === this.table.from &&
      other.table.to === this.table.to &&
      other.signature === this.signature
    );
  }

  private getCtx(dom: HTMLElement): TableWidgetCtx | undefined {
    return (dom as unknown as { __nnTableCtx?: TableWidgetCtx }).__nnTableCtx;
  }

  private setCtx(dom: HTMLElement, ctx: TableWidgetCtx) {
    (dom as unknown as { __nnTableCtx?: TableWidgetCtx }).__nnTableCtx = ctx;
  }

  private syncContextFromActiveCell(dom: HTMLElement, ctx: TableWidgetCtx) {
    const activeEl =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    if (!activeEl || !dom.contains(activeEl)) return;
    const cell = activeEl.closest<HTMLElement>('[data-nn-row][data-nn-col]');
    if (!cell || !dom.contains(cell) || cell.dataset.rendered === 'true') return;
    const r = Number(cell.getAttribute('data-nn-row'));
    const c = Number(cell.getAttribute('data-nn-col'));
    if (!Number.isFinite(r) || !Number.isFinite(c)) return;
    const cleanVal = encodeEditableToTableCellMarkdown(readEditableCellText(cell));
    if (r === -1 && c >= 0 && c < ctx.headers.length) {
      if (cleanVal.trim().length > 0) {
        ctx.customEditedHeaderCols.add(c);
        ctx.headers[c] = cleanVal;
      } else {
        ctx.customEditedHeaderCols.delete(c);
        ctx.headers[c] = getHeaderPlaceholderLabel(cell, c);
      }
    } else if (r >= 0 && r < ctx.rows.length && c >= 0 && c < ctx.headers.length) {
      ctx.rows[r][c] = cleanVal;
    }
  }

  private flushPendingTableCommit(dom: HTMLElement, ctx: TableWidgetCtx) {
    if (ctx.commitTimer) {
      clearTimeout(ctx.commitTimer);
      ctx.commitTimer = null;
    }
    if (ctx.destroyed) {
      ctx.pendingCommit = null;
      return;
    }
    this.syncContextFromActiveCell(dom, ctx);
    if (ctx.pendingCommit) {
      const { headers, alignments, rows } = ctx.pendingCommit;
      ctx.pendingCommit = null;
      this.commitTable(dom, ctx, headers, alignments, rows);
    }
  }

  private queueCommitTable(
    dom: HTMLElement,
    ctx: TableWidgetCtx,
    nextHeaders: string[],
    nextAlignments: TableAlign[],
    nextRows: string[][],
    delayMs = TABLE_IDLE_COMMIT_MS
  ) {
    if (ctx.view.state.readOnly || ctx.destroyed) return;
    ctx.pendingCommit = {
      headers: nextHeaders,
      alignments: nextAlignments,
      rows: nextRows,
    };
    if (ctx.commitTimer) {
      clearTimeout(ctx.commitTimer);
    }
    ctx.commitTimer = setTimeout(() => {
      ctx.commitTimer = null;
      if (ctx.destroyed) {
        ctx.pendingCommit = null;
        return;
      }
      if (ctx.isComposing && ctx.pendingCommit) {
        const pending = ctx.pendingCommit;
        this.queueCommitTable(dom, ctx, pending.headers, pending.alignments, pending.rows, delayMs);
        return;
      }
      if (ctx.pendingCommit) {
        const { headers, alignments, rows } = ctx.pendingCommit;
        ctx.pendingCommit = null;
        this.commitTable(dom, ctx, headers, alignments, rows);
      }
    }, delayMs);
  }

  private commitTable(
    dom: HTMLElement,
    ctx: TableWidgetCtx,
    nextHeaders: string[],
    nextAlignments: TableAlign[],
    nextRows: string[][]
  ) {
    if (ctx.view.state.readOnly || ctx.destroyed) return;
    const nextMarkdown = serializeGfmTable(nextHeaders, nextAlignments, nextRows);
    const docLen = ctx.view.state.doc.length;
    const prevFrom = Math.max(0, Math.min(ctx.from, docLen));
    const prevTo = Math.max(prevFrom, Math.min(ctx.to, docLen));
    const currentSlice = ctx.view.state.sliceDoc(prevFrom, prevTo);
    if (currentSlice === nextMarkdown) return;

    // Preserve active cell index & exact caret offsets across any CodeMirror update
    const activeEl =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    let preservedFocus: { row: number; col: number; start: number; end: number } | null = null;
    if (!ctx.pendingFocus && activeEl && dom.contains(activeEl)) {
      const activeCell = activeEl.closest<HTMLElement>('[data-nn-row][data-nn-col]');
      if (activeCell && dom.contains(activeCell)) {
        const r = Number(activeCell.getAttribute('data-nn-row'));
        const c = Number(activeCell.getAttribute('data-nn-col'));
        const offsets = getCellSelectionOffsets(activeCell);
        if (Number.isFinite(r) && Number.isFinite(c) && offsets) {
          preservedFocus = { row: r, col: c, start: offsets.start, end: offsets.end };
        }
      }
    }

    ctx.headers = nextHeaders.slice();
    ctx.alignments = nextAlignments.slice();
    ctx.rows = nextRows.map(r => [...r]);
    ctx.from = prevFrom;
    ctx.to = prevFrom + nextMarkdown.length;

    ctx.view.dispatch({
      changes: { from: prevFrom, to: prevTo, insert: nextMarkdown },
    });

    // If CodeMirror or DOM reconciliation moved focus/selection away from the active cell, restore exact caret offset
    if (preservedFocus && dom.isConnected) {
      const targetCell = dom.querySelector<HTMLElement>(
        `[data-nn-row="${preservedFocus.row}"][data-nn-col="${preservedFocus.col}"]`
      );
      if (targetCell) {
        const currentOffsets =
          document.activeElement === targetCell ? getCellSelectionOffsets(targetCell) : null;
        if (
          document.activeElement !== targetCell ||
          !currentOffsets ||
          currentOffsets.start !== preservedFocus.start ||
          currentOffsets.end !== preservedFocus.end
        ) {
          targetCell.focus({ preventScroll: true });
          restoreCellSelectionOffsets(targetCell, preservedFocus.start, preservedFocus.end);
        }
      }
    }
  }

  private deleteTable(ctx: TableWidgetCtx) {
    if (ctx.view.state.readOnly) return;
    const doc = ctx.view.state.doc;
    let delFrom = Math.max(0, Math.min(ctx.from, doc.length));
    let delTo = Math.max(delFrom, Math.min(ctx.to, doc.length));

    if (delTo < doc.length && doc.sliceString(delTo, delTo + 1) === '\n') {
      delTo += 1;
      if (
        delFrom >= 2 &&
        doc.sliceString(delFrom - 2, delFrom) === '\n\n' &&
        delTo < doc.length &&
        doc.sliceString(delTo, delTo + 1) === '\n'
      ) {
        delTo += 1;
      }
    } else if (delFrom > 0 && doc.sliceString(delFrom - 1, delFrom) === '\n') {
      delFrom -= 1;
    }

    ctx.view.focus();
    ctx.view.dispatch({
      effects: setRawTableEffect.of(null),
      changes: { from: delFrom, to: delTo, insert: '' },
      selection: { anchor: delFrom },
    });
  }

  private renderUnfocusedCellDisplay(
    dom: HTMLElement,
    ctx: TableWidgetCtx,
    editable: HTMLElement,
    row: number,
    col: number,
    rawCellValue: string,
    isHeader: boolean
  ) {
    let displayMarkdown = rawCellValue;
    if (isHeader) {
      const placeholderHint = ctx.headerPlaceholders[col] || getDefaultHeaderLabel(col);
      const headerState = ctx.customEditedHeaderCols.has(col)
        ? { domText: rawCellValue, placeholder: placeholderHint, isDefault: false }
        : getHeaderCellRenderState(rawCellValue, col, placeholderHint);
      ctx.headerPlaceholders[col] = headerState.placeholder;
      editable.setAttribute('data-placeholder', headerState.placeholder);
      displayMarkdown = headerState.domText;
    }

    const readOnlyFlag = ctx.view.state.readOnly ? 'true' : 'false';
    if (
      editable.dataset.rawCellValue === displayMarkdown &&
      editable.dataset.renderedReadonly === readOnlyFlag &&
      (displayMarkdown === ''
        ? editable.dataset.rendered !== 'true' && editable.childNodes.length === 0
        : editable.dataset.rendered === 'true')
    ) {
      return;
    }

    editable.dataset.rawCellValue = displayMarkdown;
    editable.dataset.renderedReadonly = readOnlyFlag;

    if (!displayMarkdown) {
      delete editable.dataset.rendered;
      editable.replaceChildren();
      return;
    }

    renderTableCellMarkdownDOM(editable, displayMarkdown, {
      readOnly: ctx.view.state.readOnly,
      onToggleCheckbox: lineIndex => {
        this.handleToggleCellCheckbox(dom, ctx, row, col, lineIndex);
      },
    });
  }

  private enterCellEditMode(
    editable: HTMLElement,
    ctx: TableWidgetCtx,
    row: number,
    col: number,
    placeCaretAtEnd = false
  ) {
    const isHeader = row === -1;
    let rawCellValue = isHeader ? (ctx.headers[col] ?? '') : (ctx.rows[row]?.[col] ?? '');
    if (
      isHeader &&
      !ctx.customEditedHeaderCols.has(col) &&
      isDefaultHeaderLabel(rawCellValue)
    ) {
      rawCellValue = '';
      editable.dataset.placeholderPristine = 'true';
    } else {
      delete editable.dataset.placeholderPristine;
    }

    const editableText = decodeTableCellToEditable(rawCellValue);
    setEditableCellText(editable, editableText);
    if (placeCaretAtEnd) {
      restoreEditableCellSelectionOffsets(editable, editableText.length, editableText.length);
    }
  }

  private handleToggleCellCheckbox(
    dom: HTMLElement,
    ctx: TableWidgetCtx,
    row: number,
    col: number,
    lineIndex: number
  ) {
    if (ctx.view.state.readOnly || ctx.destroyed) return;
    if (ctx.pendingCommit) {
      this.flushPendingTableCommit(dom, ctx);
    }
    const isHeader = row === -1;
    const currentVal = isHeader ? (ctx.headers[col] ?? '') : (ctx.rows[row]?.[col] ?? '');
    const nextVal = toggleTableCellTaskLine(currentVal, lineIndex);
    if (nextVal === currentVal) return;

    if (isHeader && col >= 0 && col < ctx.headers.length) {
      ctx.customEditedHeaderCols.add(col);
      ctx.headers[col] = nextVal;
    } else if (!isHeader && ctx.rows[row] && col >= 0 && col < ctx.headers.length) {
      ctx.rows[row][col] = nextVal;
    } else {
      return;
    }

    const cellEl = dom.querySelector<HTMLElement>(
      `[data-nn-row="${row}"][data-nn-col="${col}"]`
    );
    if (cellEl && document.activeElement !== cellEl) {
      this.renderUnfocusedCellDisplay(dom, ctx, cellEl, row, col, nextVal, isHeader);
    }
    this.commitTable(dom, ctx, ctx.headers, ctx.alignments, ctx.rows);
  }

  private focusCell(dom: HTMLElement, row: number, col: number, placeAtEnd = true) {
    const target = dom.querySelector<HTMLElement>(
      `[data-nn-row="${row}"][data-nn-col="${col}"]`
    );
    if (!target) return;
    const ctx = this.getCtx(dom);
    if (ctx && target.dataset.rendered === 'true') {
      this.enterCellEditMode(target, ctx, row, col, false);
    }
    const currentText = readEditableCellText(target);
    if (
      row === -1 &&
      !ctx?.customEditedHeaderCols.has(col) &&
      isDefaultHeaderLabel(currentText)
    ) {
      if (currentText.length > 0 || target.childNodes.length > 0) {
        target.replaceChildren();
      }
      target.dataset.placeholderPristine = 'true';
    }
    target.focus();
    const afterText = readEditableCellText(target);
    if (row === -1 && afterText.length === 0) {
      return;
    }
    if (placeAtEnd && typeof window !== 'undefined' && typeof document !== 'undefined') {
      restoreEditableCellSelectionOffsets(target, afterText.length, afterText.length);
    }
  }

  private updateToolbarState(ctx: TableWidgetCtx) {
    const readOnly = ctx.view.state.readOnly;
    ctx.toolbarEl.style.display = readOnly ? 'none' : '';

    const delRowBtn = ctx.toolbarEl.querySelector<HTMLButtonElement>('[data-action="del-row"]');
    if (delRowBtn) {
      delRowBtn.disabled = ctx.rows.length <= 1;
    }
    const delColBtn = ctx.toolbarEl.querySelector<HTMLButtonElement>('[data-action="del-col"]');
    if (delColBtn) {
      delColBtn.disabled = ctx.headers.length <= 1;
    }

    const activeAlign = ctx.alignments[ctx.activeCol] || 'left';
    (['left', 'center', 'right'] as TableAlign[]).forEach(align => {
      const btn = ctx.toolbarEl.querySelector<HTMLButtonElement>(`[data-align="${align}"]`);
      if (btn) {
        btn.setAttribute('data-active', activeAlign === align ? 'true' : 'false');
      }
    });
  }

  private buildCellElement(
    dom: HTMLElement,
    ctx: TableWidgetCtx,
    row: number,
    col: number,
    value: string,
    isHeader: boolean
  ): HTMLElement {
    const cellTag = isHeader ? 'th' : 'td';
    const wrapperCell = document.createElement(cellTag);
    const align = ctx.alignments[col] || 'left';
    wrapperCell.className = isHeader ? 'cm-nn-th' : 'cm-nn-td';
    wrapperCell.style.textAlign = align;

    const editable = document.createElement('div');
    editable.className = 'cm-nn-table-cell';
    editable.contentEditable = ctx.view.state.readOnly ? 'false' : 'true';
    editable.spellcheck = true;
    editable.setAttribute('role', 'textbox');
    editable.setAttribute('data-nn-row', String(row));
    editable.setAttribute('data-nn-col', String(col));
    editable.style.textAlign = align;

    this.renderUnfocusedCellDisplay(dom, ctx, editable, row, col, value, isHeader);
    const initialDisplayValue = editable.dataset.rawCellValue ?? '';

    const previewStrip = document.createElement('div');
    previewStrip.className = 'cm-nn-cell-images';
    previewStrip.style.display = 'none';
    this.syncCellImagePreviews(previewStrip, initialDisplayValue);
    previewStrip.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      editable.focus();
    });

    wrapperCell.addEventListener('mousedown', e => {
      e.stopPropagation();
      if (e.target === wrapperCell) {
        e.preventDefault();
        editable.focus();
      }
    });

    editable.addEventListener('focus', () => {
      ctx.activeRow = row;
      ctx.activeCol = col;
      dom.setAttribute('data-focused', 'true');
      this.updateToolbarState(ctx);
      if (editable.dataset.rendered === 'true') {
        this.enterCellEditMode(editable, ctx, row, col, true);
        return;
      }
      const curText = readEditableCellText(editable);
      if (
        isHeader &&
        !ctx.customEditedHeaderCols.has(col) &&
        isDefaultHeaderLabel(curText)
      ) {
        if (curText.length > 0 || editable.childNodes.length > 0) {
          editable.replaceChildren();
        }
        editable.dataset.placeholderPristine = 'true';
      } else {
        delete editable.dataset.placeholderPristine;
      }
    });

    editable.addEventListener('mouseup', e => {
      e.stopPropagation();
    });

    editable.addEventListener('blur', () => {
      ctx.isComposing = false;
      delete editable.dataset.placeholderPristine;
      if (editable.dataset.rendered !== 'true') {
        if (isHeader) {
          clearEmptyContentEditableNodes(editable);
          const cleanVal = encodeEditableToTableCellMarkdown(readEditableCellText(editable));
          if (cleanVal.trim().length === 0) {
            editable.replaceChildren();
            ctx.customEditedHeaderCols.delete(col);
            const fallbackHeader = getHeaderPlaceholderLabel(editable, col);
            if (ctx.headers[col] !== fallbackHeader) {
              ctx.headers[col] = fallbackHeader;
              ctx.pendingCommit = {
                headers: [...ctx.headers],
                alignments: [...ctx.alignments],
                rows: ctx.rows.map(r => [...r]),
              };
            }
          } else {
            ctx.customEditedHeaderCols.add(col);
            if (ctx.headers[col] !== cleanVal) {
              ctx.headers[col] = cleanVal;
              ctx.pendingCommit = {
                headers: [...ctx.headers],
                alignments: [...ctx.alignments],
                rows: ctx.rows.map(r => [...r]),
              };
            }
          }
        } else {
          const cleanVal = encodeEditableToTableCellMarkdown(readEditableCellText(editable));
          if (ctx.rows[row] && ctx.rows[row][col] !== cleanVal) {
            ctx.rows[row][col] = cleanVal;
            ctx.pendingCommit = {
              headers: [...ctx.headers],
              alignments: [...ctx.alignments],
              rows: ctx.rows.map(r => [...r]),
            };
          }
        }
      }
      this.flushPendingTableCommit(dom, ctx);
      const finalVal = isHeader ? (ctx.headers[col] ?? '') : (ctx.rows[row]?.[col] ?? '');
      this.renderUnfocusedCellDisplay(dom, ctx, editable, row, col, finalVal, isHeader);
      this.syncCellImagePreviews(previewStrip, editable.dataset.rawCellValue ?? '');
      requestAnimationFrame(() => {
        if (!dom.contains(document.activeElement)) {
          dom.removeAttribute('data-focused');
        }
      });
    });

    editable.addEventListener('mousedown', e => {
      e.stopPropagation();
    });

    editable.addEventListener('compositionstart', () => {
      ctx.isComposing = true;
      if (editable.dataset.rendered === 'true') {
        this.enterCellEditMode(editable, ctx, row, col, true);
      }
      const curText = readEditableCellText(editable);
      if (
        isHeader &&
        !ctx.customEditedHeaderCols.has(col) &&
        isDefaultHeaderLabel(curText)
      ) {
        if (curText.length > 0 || editable.childNodes.length > 0) {
          editable.replaceChildren();
        }
        delete editable.dataset.placeholderPristine;
      }
    });

    editable.addEventListener('compositionend', () => {
      ctx.isComposing = false;
    });

    const applyCellInputUpdate = (editableText: string) => {
      const rawVal = encodeEditableToTableCellMarkdown(editableText);
      const nextHeaders = [...ctx.headers];
      const nextRows = ctx.rows.map(r => [...r]);
      if (isHeader) {
        if (rawVal.trim().length > 0) {
          ctx.customEditedHeaderCols.add(col);
          nextHeaders[col] = rawVal;
        } else {
          ctx.customEditedHeaderCols.delete(col);
          nextHeaders[col] = getHeaderPlaceholderLabel(editable, col);
        }
      } else if (nextRows[row]) {
        nextRows[row][col] = rawVal;
      }
      ctx.headers = nextHeaders;
      ctx.rows = nextRows;
      this.syncCellImagePreviews(previewStrip, rawVal);
      this.queueCommitTable(dom, ctx, nextHeaders, ctx.alignments, nextRows, TABLE_IDLE_COMMIT_MS);
    };

    editable.addEventListener('input', () => {
      if (ctx.view.state.readOnly) return;
      delete editable.dataset.placeholderPristine;
      delete editable.dataset.rendered;
      clearEmptyContentEditableNodes(editable);
      const normalizedText = normalizeActiveEditableCellDOM(editable);
      applyCellInputUpdate(normalizedText);
    });

    editable.addEventListener('paste', e => {
      e.preventDefault();
      e.stopPropagation();
      if (ctx.view.state.readOnly) return;
      if (editable.dataset.rendered === 'true') {
        this.enterCellEditMode(editable, ctx, row, col, true);
      }
      const curText = readEditableCellText(editable);
      if (
        isHeader &&
        !ctx.customEditedHeaderCols.has(col) &&
        isDefaultHeaderLabel(curText)
      ) {
        if (curText.length > 0 || editable.childNodes.length > 0) {
          editable.replaceChildren();
        }
        delete editable.dataset.placeholderPristine;
      }
      const plain = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
      const currentText = readEditableCellText(editable);
      const offsets = getEditableCellSelectionOffsets(editable) || {
        start: currentText.length,
        end: currentText.length,
      };
      const nextText =
        currentText.slice(0, offsets.start) + plain + currentText.slice(offsets.end);
      const nextCaret = offsets.start + plain.length;
      setEditableCellText(editable, nextText);
      restoreEditableCellSelectionOffsets(editable, nextCaret, nextCaret);
      applyCellInputUpdate(nextText);
    });

    editable.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key === 's' || e.key === 'S')) {
        this.flushPendingTableCommit(dom, ctx);
        return;
      }
      e.stopPropagation();

      if (e.key === 'Tab') {
        delete editable.dataset.placeholderPristine;
        this.flushPendingTableCommit(dom, ctx);
        e.preventDefault();
        const cols = ctx.headers.length;
        const totalBodyRows = ctx.rows.length;
        if (e.shiftKey) {
          if (col > 0) {
            this.focusCell(dom, row, col - 1);
          } else if (row > 0) {
            this.focusCell(dom, row - 1, cols - 1);
          } else if (row === 0) {
            this.focusCell(dom, -1, cols - 1);
          } else {
            // Exit before table
            const exitPos = Math.max(0, ctx.from - 1);
            ctx.view.focus();
            ctx.view.dispatch({ selection: { anchor: exitPos } });
          }
        } else {
          if (col + 1 < cols) {
            this.focusCell(dom, row, col + 1);
          } else if (row + 1 < totalBodyRows) {
            this.focusCell(dom, row + 1, 0);
          } else {
            // Tab on last cell adds a new row below and focuses its first cell
            if (!ctx.view.state.readOnly) {
              const newRow = Array.from({ length: cols }, () => '');
              const nextRows = [...ctx.rows.map(r => [...r]), newRow];
              ctx.pendingFocus = { row: nextRows.length - 1, col: 0 };
              this.commitTable(dom, ctx, ctx.headers, ctx.alignments, nextRows);
            }
          }
        }
        return;
      }

      if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (ctx.view.state.readOnly) return;
        delete editable.dataset.placeholderPristine;
        if (editable.dataset.rendered === 'true') {
          this.enterCellEditMode(editable, ctx, row, col, true);
        }
        const nextEditable = applyTableCellShiftEnter(editable);
        applyCellInputUpdate(nextEditable);
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        delete editable.dataset.placeholderPristine;
        this.flushPendingTableCommit(dom, ctx);
        e.preventDefault();
        if (ctx.view.state.readOnly) return;
        const insertIdx = row < 0 ? 0 : row + 1;
        const newRow = Array.from({ length: ctx.headers.length }, () => '');
        const nextRows = ctx.rows.map(r => [...r]);
        nextRows.splice(insertIdx, 0, newRow);
        ctx.pendingFocus = { row: insertIdx, col };
        this.commitTable(dom, ctx, ctx.headers, ctx.alignments, nextRows);
        return;
      }

      if (e.key === 'Escape') {
        delete editable.dataset.placeholderPristine;
        this.flushPendingTableCommit(dom, ctx);
        e.preventDefault();
        const exitPos = Math.min(ctx.view.state.doc.length, ctx.to);
        ctx.view.focus();
        ctx.view.dispatch({ selection: { anchor: exitPos } });
        return;
      }

      if (e.key === 'ArrowUp' && row === -1) {
        delete editable.dataset.placeholderPristine;
        this.flushPendingTableCommit(dom, ctx);
        e.preventDefault();
        const exitPos = Math.max(0, ctx.from - 1);
        ctx.view.focus();
        ctx.view.dispatch({ selection: { anchor: exitPos } });
        return;
      }

      if (e.key === 'ArrowDown' && row === ctx.rows.length - 1) {
        delete editable.dataset.placeholderPristine;
        this.flushPendingTableCommit(dom, ctx);
        e.preventDefault();
        const afterPos = Math.min(ctx.view.state.doc.length, ctx.to + 1);
        ctx.view.focus();
        ctx.view.dispatch({ selection: { anchor: afterPos } });
        return;
      }

      if (
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        delete editable.dataset.placeholderPristine;
        return;
      }

      if (
        isHeader &&
        !ctx.customEditedHeaderCols.has(col) &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.length === 1
      ) {
        const curText = readEditableCellText(editable);
        if (isDefaultHeaderLabel(curText)) {
          if (curText.length > 0 || editable.childNodes.length > 0) {
            editable.replaceChildren();
          }
        }
        delete editable.dataset.placeholderPristine;
      }
    });

    wrapperCell.appendChild(editable);
    wrapperCell.appendChild(previewStrip);
    return wrapperCell;
  }

  private syncCellImagePreviews(container: HTMLElement, cellValue: string) {
    const matches = extractImageMatchesFromLine(cellValue);
    const sig = matches.map(m => `${m.alt}|${m.src}`).join(';;');
    if (container.getAttribute('data-img-sig') === sig) return;
    container.setAttribute('data-img-sig', sig);
    container.replaceChildren();
    if (matches.length === 0) {
      container.style.display = 'none';
      return;
    }
    container.style.display = 'flex';
    for (const match of matches) {
      const thumb = document.createElement('img');
      thumb.className = 'cm-nn-cell-thumb';
      thumb.alt = match.alt || 'image';
      thumb.loading = 'lazy';
      const trimmed = match.src.trim();
      const imageId = extractImageIdFromUri(trimmed);
      if (imageId) {
        const cached = getCachedImageObjectUrl(imageId);
        if (cached) {
          thumb.src = cached;
        } else {
          thumb.style.display = 'none';
          void resolveImageUrl(trimmed).then(resolved => {
            if (resolved) {
              thumb.src = resolved;
              thumb.style.display = 'block';
            }
          });
        }
      } else if (isAllowedDirectImageUri(trimmed)) {
        thumb.src = trimmed;
      } else {
        continue;
      }
      container.appendChild(thumb);
    }
    if (container.childElementCount === 0) {
      container.style.display = 'none';
    }
  }

  private renderTableGrid(dom: HTMLElement, ctx: TableWidgetCtx) {
    const tableEl = document.createElement('table');
    tableEl.className = 'cm-nn-table';

    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    ctx.headers.forEach((h, cIdx) => {
      headTr.appendChild(this.buildCellElement(dom, ctx, -1, cIdx, h, true));
    });
    thead.appendChild(headTr);
    tableEl.appendChild(thead);

    const tbody = document.createElement('tbody');
    ctx.rows.forEach((rowCells, rIdx) => {
      const tr = document.createElement('tr');
      for (let cIdx = 0; cIdx < ctx.headers.length; cIdx++) {
        tr.appendChild(this.buildCellElement(dom, ctx, rIdx, cIdx, rowCells[cIdx] ?? '', false));
      }
      tbody.appendChild(tr);
    });
    tableEl.appendChild(tbody);

    ctx.tableHost.replaceChildren(tableEl);
    this.updateToolbarState(ctx);
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-nn-table-widget';

    const toolbarEl = document.createElement('div');
    toolbarEl.className = 'cm-nn-table-toolbar';

    const tableHost = document.createElement('div');
    tableHost.className = 'cm-nn-table-scroll';

    const ctx: TableWidgetCtx = {
      view,
      from: this.table.from,
      to: this.table.to,
      headers: [...this.table.headers],
      headerPlaceholders: this.table.headers.map((h, idx) => {
        const trimmed = (h || '').trim();
        return trimmed && DEFAULT_TABLE_HEADER_RE.test(trimmed)
          ? trimmed
          : getDefaultHeaderLabel(idx);
      }),
      customEditedHeaderCols: new Set<number>(),
      alignments: [...this.table.alignments],
      rows: this.table.rows.map(r => [...r]),
      activeRow: 0,
      activeCol: 0,
      pendingFocus: null,
      tableHost,
      toolbarEl,
      isComposing: false,
      destroyed: false,
    };
    this.setCtx(dom, ctx);
    (dom as unknown as { __nnFlushTable?: () => void }).__nnFlushTable = () => {
      this.flushPendingTableCommit(dom, ctx);
    };

    dom.addEventListener('mousedown', e => {
      e.stopPropagation();
    });

    const mkBtn = (
      label: string,
      title: string,
      onClick: () => void,
      extraAttrs?: Record<string, string>
    ) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cm-nn-table-btn';
      btn.textContent = label;
      btn.title = title;
      if (extraAttrs) {
        for (const [k, v] of Object.entries(extraAttrs)) {
          btn.setAttribute(k, v);
        }
      }
      btn.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      });
      return btn;
    };

    const leftGroup = document.createElement('div');
    leftGroup.className = 'cm-nn-table-btn-group';
    leftGroup.appendChild(
      mkBtn('+ Row', 'Add row below active row', () => {
        this.flushPendingTableCommit(dom, ctx);
        const insertIdx =
          ctx.activeRow < 0 ? 0 : Math.min(ctx.rows.length, ctx.activeRow + 1);
        const newRow = Array.from({ length: ctx.headers.length }, () => '');
        const nextRows = ctx.rows.map(r => [...r]);
        nextRows.splice(insertIdx, 0, newRow);
        ctx.pendingFocus = { row: insertIdx, col: Math.min(ctx.activeCol, ctx.headers.length - 1) };
        this.commitTable(dom, ctx, ctx.headers, ctx.alignments, nextRows);
      })
    );
    leftGroup.appendChild(
      mkBtn('+ Col', 'Add column to the right', () => {
        this.flushPendingTableCommit(dom, ctx);
        const nextColIdx = ctx.headers.length;
        const nextPlaceholder = getDefaultHeaderLabel(nextColIdx);
        ctx.headerPlaceholders = [...ctx.headerPlaceholders, nextPlaceholder];
        ctx.customEditedHeaderCols.delete(nextColIdx);
        const nextHeaders = [...ctx.headers, nextPlaceholder];
        const nextAlignments: TableAlign[] = [...ctx.alignments, 'left'];
        const nextRows = ctx.rows.map(r => [...r, '']);
        ctx.pendingFocus = { row: -1, col: nextColIdx };
        this.commitTable(dom, ctx, nextHeaders, nextAlignments, nextRows);
      })
    );
    leftGroup.appendChild(
      mkBtn(
        'Del Row',
        'Delete active row',
        () => {
          this.flushPendingTableCommit(dom, ctx);
          if (ctx.rows.length <= 1) return;
          const targetIdx =
            ctx.activeRow >= 0 && ctx.activeRow < ctx.rows.length
              ? ctx.activeRow
              : ctx.rows.length - 1;
          const nextRows = ctx.rows.filter((_, idx) => idx !== targetIdx).map(r => [...r]);
          const nextFocusRow = Math.min(targetIdx, nextRows.length - 1);
          ctx.pendingFocus = {
            row: nextFocusRow,
            col: Math.min(ctx.activeCol, ctx.headers.length - 1),
          };
          this.commitTable(dom, ctx, ctx.headers, ctx.alignments, nextRows);
        },
        { 'data-action': 'del-row' }
      )
    );
    leftGroup.appendChild(
      mkBtn(
        'Del Col',
        'Delete active column',
        () => {
          this.flushPendingTableCommit(dom, ctx);
          if (ctx.headers.length <= 1) return;
          const targetCol = Math.max(0, Math.min(ctx.activeCol, ctx.headers.length - 1));
          const nextHeaders = ctx.headers.filter((_, idx) => idx !== targetCol);
          ctx.headerPlaceholders = ctx.headerPlaceholders.filter((_, idx) => idx !== targetCol);
          const nextCustomCols = new Set<number>();
          ctx.customEditedHeaderCols.forEach(cIdx => {
            if (cIdx < targetCol) nextCustomCols.add(cIdx);
            else if (cIdx > targetCol) nextCustomCols.add(cIdx - 1);
          });
          ctx.customEditedHeaderCols = nextCustomCols;
          const nextAlignments = ctx.alignments.filter((_, idx) => idx !== targetCol);
          const nextRows = ctx.rows.map(r => r.filter((_, idx) => idx !== targetCol));
          const nextCol = Math.min(targetCol, nextHeaders.length - 1);
          ctx.activeCol = nextCol;
          ctx.pendingFocus = { row: ctx.activeRow, col: nextCol };
          this.commitTable(dom, ctx, nextHeaders, nextAlignments, nextRows);
        },
        { 'data-action': 'del-col' }
      )
    );

    const alignGroup = document.createElement('div');
    alignGroup.className = 'cm-nn-table-btn-group';
    const alignDefs: { align: TableAlign; title: string; svg: string }[] = [
      {
        align: 'left',
        title: 'Align column Left',
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="18" y2="18"/></svg>',
      },
      {
        align: 'center',
        title: 'Align column Center',
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>',
      },
      {
        align: 'right',
        title: 'Align column Right',
        svg: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="6" y1="18" x2="21" y2="18"/></svg>',
      },
    ];
    for (const def of alignDefs) {
      const btn = mkBtn('', def.title, () => {
        this.flushPendingTableCommit(dom, ctx);
        const targetCol = Math.max(0, Math.min(ctx.activeCol, ctx.headers.length - 1));
        const nextAlignments = [...ctx.alignments];
        nextAlignments[targetCol] = def.align;
        ctx.pendingFocus = { row: ctx.activeRow, col: targetCol };
        this.commitTable(dom, ctx, ctx.headers, nextAlignments, ctx.rows);
      }, { 'data-align': def.align });
      btn.innerHTML = def.svg;
      alignGroup.appendChild(btn);
    }

    const rawGroup = document.createElement('div');
    rawGroup.className = 'cm-nn-table-btn-group';
    rawGroup.appendChild(
      mkBtn('</> Raw', 'Edit raw Markdown table pipes', () => {
        this.flushPendingTableCommit(dom, ctx);
        ctx.view.focus();
        ctx.view.dispatch({
          effects: setRawTableEffect.of({ from: ctx.from, to: ctx.to }),
          selection: { anchor: ctx.from },
        });
      })
    );
    const delTableBtn = mkBtn(
      '',
      'Delete entire table (Ctrl+Z to undo)',
      () => {
        this.flushPendingTableCommit(dom, ctx);
        this.deleteTable(ctx);
      },
      { 'data-action': 'del-table', 'data-danger': 'true' }
    );
    delTableBtn.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg><span>Del Table</span>';
    rawGroup.appendChild(delTableBtn);

    toolbarEl.appendChild(leftGroup);
    toolbarEl.appendChild(alignGroup);
    toolbarEl.appendChild(rawGroup);

    dom.appendChild(toolbarEl);
    dom.appendChild(tableHost);

    this.renderTableGrid(dom, ctx);
    return dom;
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const ctx = this.getCtx(dom);
    if (!ctx) return false;

    const prevRows = ctx.rows.length;
    const prevCols = ctx.headers.length;
    const nextCols = this.table.headers.length;
    const nextRowsCount = this.table.rows.length;

    ctx.view = view;
    ctx.from = this.table.from;
    ctx.to = this.table.to;
    ctx.destroyed = false;

    const pending = ctx.pendingFocus;
    ctx.pendingFocus = null;

    const activeEl =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const isTableFocused = Boolean(activeEl && dom.contains(activeEl));

    // When a cell inside this table is actively focused and no structural toolbar/Tab/Enter
    // navigation is pending, NEVER overwrite activeElement or rebuild the table child DOM.
    if (isTableFocused && !pending) {
      ctx.alignments = [...this.table.alignments];
      if (prevRows === nextRowsCount && prevCols === nextCols) {
        const activeCell = activeEl!.closest<HTMLElement>('[data-nn-row][data-nn-col]');
        const cells = dom.querySelectorAll<HTMLElement>('[data-nn-row][data-nn-col]');
        cells.forEach(cell => {
          const r = Number(cell.getAttribute('data-nn-row'));
          const c = Number(cell.getAttribute('data-nn-col'));
          const align = ctx.alignments[c] || 'left';
          cell.style.textAlign = align;
          if (cell.parentElement) {
            cell.parentElement.style.textAlign = align;
          }
          cell.contentEditable = view.state.readOnly ? 'false' : 'true';
          if (cell === activeEl || cell === activeCell || cell.contains(activeEl)) {
            if (cell.dataset.rendered === 'true') return;
            const localVal = encodeEditableToTableCellMarkdown(readEditableCellText(cell));
            if (r === -1 && c >= 0 && c < ctx.headers.length) {
              if (localVal.trim().length > 0) {
                ctx.customEditedHeaderCols.add(c);
                ctx.headers[c] = localVal;
              } else {
                ctx.customEditedHeaderCols.delete(c);
                ctx.headers[c] = getHeaderPlaceholderLabel(cell, c);
              }
            } else if (r >= 0 && ctx.rows[r]) {
              ctx.rows[r][c] = localVal;
            }
            return;
          }
          if (!ctx.pendingCommit) {
            const expected = r === -1 ? (this.table.headers[c] ?? '') : (this.table.rows[r]?.[c] ?? '');
            if (r === -1 && c >= 0 && c < ctx.headers.length) {
              ctx.headers[c] = expected;
              this.renderUnfocusedCellDisplay(dom, ctx, cell, r, c, expected, true);
              const previewEl = cell.parentElement?.querySelector<HTMLElement>('.cm-nn-cell-images');
              if (previewEl) {
                this.syncCellImagePreviews(previewEl, cell.dataset.rawCellValue ?? '');
              }
              return;
            }
            if (r >= 0 && ctx.rows[r]) ctx.rows[r][c] = expected;
            this.renderUnfocusedCellDisplay(dom, ctx, cell, r, c, expected, false);
            const previewEl = cell.parentElement?.querySelector<HTMLElement>('.cm-nn-cell-images');
            if (previewEl) {
              this.syncCellImagePreviews(previewEl, expected);
            }
          }
        });
      }
      this.updateToolbarState(ctx);
      return true;
    }

    ctx.headers = [...this.table.headers];
    ctx.alignments = [...this.table.alignments];
    ctx.rows = this.table.rows.map(r => [...r]);
    if (prevCols !== nextCols) {
      ctx.headerPlaceholders = ctx.headers.map((h, idx) => {
        const trimmed = (h || '').trim();
        return trimmed && DEFAULT_TABLE_HEADER_RE.test(trimmed)
          ? trimmed
          : (ctx.headerPlaceholders[idx] || getDefaultHeaderLabel(idx));
      });
    }

    if (prevRows === nextRowsCount && prevCols === nextCols && !pending) {
      const cells = dom.querySelectorAll<HTMLElement>('[data-nn-row][data-nn-col]');
      cells.forEach(cell => {
        const r = Number(cell.getAttribute('data-nn-row'));
        const c = Number(cell.getAttribute('data-nn-col'));
        const expected = r === -1 ? (ctx.headers[c] ?? '') : (ctx.rows[r]?.[c] ?? '');
        const align = ctx.alignments[c] || 'left';
        cell.style.textAlign = align;
        if (cell.parentElement) {
          cell.parentElement.style.textAlign = align;
        }
        cell.contentEditable = view.state.readOnly ? 'false' : 'true';
        if (r === -1) {
          if (
            ctx.customEditedHeaderCols.has(c) &&
            (cell.dataset.rawCellValue || '').trim() !== expected.trim() &&
            isDefaultHeaderLabel(expected)
          ) {
            ctx.customEditedHeaderCols.delete(c);
          }
          this.renderUnfocusedCellDisplay(dom, ctx, cell, r, c, expected, true);
          const previewEl = cell.parentElement?.querySelector<HTMLElement>('.cm-nn-cell-images');
          if (previewEl) {
            this.syncCellImagePreviews(previewEl, cell.dataset.rawCellValue ?? '');
          }
          return;
        }
        this.renderUnfocusedCellDisplay(dom, ctx, cell, r, c, expected, false);
        const previewEl = cell.parentElement?.querySelector<HTMLElement>('.cm-nn-cell-images');
        if (previewEl) {
          this.syncCellImagePreviews(previewEl, expected);
        }
      });
      this.updateToolbarState(ctx);
      return true;
    }

    this.renderTableGrid(dom, ctx);
    if (pending) {
      queueMicrotask(() => {
        this.focusCell(dom, pending.row, pending.col, true);
      });
    }
    return true;
  }

  ignoreEvent(event: Event): boolean {
    const type = event?.type || '';
    if (
      type.startsWith('key') ||
      type.startsWith('mouse') ||
      type.startsWith('pointer') ||
      type.startsWith('focus') ||
      type.startsWith('composition') ||
      type === 'input' ||
      type === 'beforeinput' ||
      type === 'paste' ||
      type === 'copy' ||
      type === 'cut' ||
      type === 'click' ||
      type === 'dblclick' ||
      type === 'contextmenu' ||
      type === 'blur'
    ) {
      return true;
    }
    return true;
  }

  destroy(dom: HTMLElement): void {
    const ctx = this.getCtx(dom);
    if (ctx) {
      ctx.destroyed = true;
      if (ctx.commitTimer) {
        clearTimeout(ctx.commitTimer);
        ctx.commitTimer = null;
      }
      ctx.pendingCommit = null;
    }
  }
}

export const tableField = StateField.define<TableFieldState>({
  create(state) {
    const tables = findAllMarkdownTables(state.doc);
    const decorations = Decoration.set(
      tables.map(t =>
        Decoration.replace({
          widget: new InteractiveTableWidget(t),
          block: true,
        }).range(t.from, t.to)
      ),
      true
    );
    return { rawRange: null, tables, decorations };
  },
  update(prev, tr) {
    let rawRange = prev.rawRange;
    let rawChanged = false;

    if (rawRange && tr.docChanged) {
      rawRange = {
        from: tr.changes.mapPos(rawRange.from, -1),
        to: tr.changes.mapPos(rawRange.to, 1),
      };
      rawChanged = true;
    }

    for (const eff of tr.effects) {
      if (eff.is(setRawTableEffect)) {
        rawRange = eff.value;
        rawChanged = true;
      }
    }

    if (rawRange && tr.selection) {
      const sel = tr.state.selection.main;
      if (sel.to < rawRange.from || sel.from > rawRange.to) {
        rawRange = null;
        rawChanged = true;
      }
    }

    if (!tr.docChanged && !rawChanged) {
      return prev;
    }

    const tables = tr.docChanged ? findAllMarkdownTables(tr.state.doc) : prev.tables;
    const decos = tables
      .filter(t => !(rawRange && rawRange.from <= t.to && rawRange.to >= t.from))
      .map(t =>
        Decoration.replace({
          widget: new InteractiveTableWidget(t),
          block: true,
        }).range(t.from, t.to)
      );

    return {
      rawRange,
      tables,
      decorations: Decoration.set(decos, true),
    };
  },
  provide: f => EditorView.decorations.from(f, val => val.decorations),
});

class TableGridToggleWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly to: number
  ) {
    super();
  }

  eq(other: TableGridToggleWidget) {
    return other.from === this.from && other.to === this.to;
  }

  toDOM(view: EditorView) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-nn-table-grid-pill';
    btn.textContent = '⊞ Grid View';
    btn.title = 'Switch back to interactive table grid';
    btn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      const targetPos = Math.max(0, this.from - 1);
      view.dispatch({
        effects: setRawTableEffect.of(null),
        selection: { anchor: targetPos },
      });
    });
    return btn;
  }

  ignoreEvent() {
    return true;
  }
}

class TaskCheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly bracketFrom: number,
    readonly bracketTo: number
  ) {
    super();
  }

  eq(other: TaskCheckboxWidget) {
    return (
      other.checked === this.checked &&
      other.bracketFrom === this.bracketFrom &&
      other.bracketTo === this.bracketTo
    );
  }

  toDOM(view: EditorView) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-nn-checkbox-widget';
    btn.setAttribute('data-checked', this.checked ? 'true' : 'false');
    btn.setAttribute('aria-label', this.checked ? 'Mark task incomplete' : 'Mark task complete');
    btn.innerHTML = this.checked
      ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
      : '';

    btn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      if (view.state.readOnly) return;
      const currentText = view.state.sliceDoc(this.bracketFrom, this.bracketTo);
      if (!/^\[[ xX]\]$/.test(currentText)) return;
      const nextText = this.checked ? '[ ]' : '[x]';
      view.dispatch({
        changes: { from: this.bracketFrom, to: this.bracketTo, insert: nextText },
      });
    });

    return btn;
  }

  ignoreEvent() {
    return true;
  }
}

class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }

  eq(other: BulletWidget) {
    return other.depth === this.depth;
  }

  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-nn-bullet-dot';
    span.setAttribute('data-depth', String(Math.min(this.depth, 3)));
    span.textContent = this.depth % 3 === 1 ? '◦' : this.depth % 3 === 2 ? '▪' : '•';
    return span;
  }
}

class HrDividerWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-nn-hr-widget';
    const line = document.createElement('span');
    line.className = 'cm-nn-hr-bar';
    wrap.appendChild(line);
    return wrap;
  }
}

class CodeFenceHeaderWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly codeText: string,
    readonly lineFrom: number
  ) {
    super();
  }

  eq(other: CodeFenceHeaderWidget) {
    return (
      other.lang === this.lang &&
      other.codeText === this.codeText &&
      other.lineFrom === this.lineFrom
    );
  }

  toDOM(view: EditorView) {
    const bar = document.createElement('span');
    bar.className = 'cm-nn-codeblock-header';

    const badge = document.createElement('span');
    badge.className = 'cm-nn-code-lang-badge';
    badge.textContent = this.lang || 'code';
    bar.appendChild(badge);

    const actions = document.createElement('span');
    actions.className = 'cm-nn-codeblock-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cm-nn-code-copy-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.title = 'Copy code block';
    copyBtn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      void navigator.clipboard?.writeText(this.codeText);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => {
        copyBtn.textContent = 'Copy';
      }, 1400);
    });
    actions.appendChild(copyBtn);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'cm-nn-code-copy-btn';
    editBtn.textContent = '</>';
    editBtn.title = 'Edit fence syntax';
    editBtn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      view.focus();
      view.dispatch({ selection: { anchor: this.lineFrom } });
    });
    actions.appendChild(editBtn);

    bar.appendChild(actions);
    return bar;
  }

  ignoreEvent() {
    return true;
  }
}

class CodeFenceFooterWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const cap = document.createElement('span');
    cap.className = 'cm-nn-codeblock-footer';
    return cap;
  }
}

interface ExtractedImageMatch {
  index: number;
  length: number;
  alt: string;
  src: string;
  title?: string;
}

function isAllowedDirectImageUri(src: string): boolean {
  const trimmed = (src || '').trim();
  return (
    /^https?:\/\//i.test(trimmed) ||
    /^data:image\//i.test(trimmed) ||
    trimmed.startsWith('blob:') ||
    /^file:\/\//i.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  );
}

function extractImageMatchesFromLine(text: string): ExtractedImageMatch[] {
  const results: ExtractedImageMatch[] = [];
  const combinedRe =
    /!\[([^\]]*)\]\((?:<([^>\n]+)>|((?:[^()\s\n]|\([^()\s\n]*\))+))(?:\s+(?:"([^"]*)"|'([^']*)'))?\)|<img\s+([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = combinedRe.exec(text)) !== null) {
    if (m[0].startsWith('![')) {
      const src = (m[2] || m[3] || '').trim();
      if (!src) continue;
      results.push({
        index: m.index,
        length: m[0].length,
        alt: m[1] || '',
        src,
        title: m[4] ?? m[5],
      });
    } else {
      const attrs = m[6] || '';
      const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
      const src = (srcMatch?.[1] || srcMatch?.[2] || srcMatch?.[3] || '').trim();
      if (!src) continue;
      const altMatch = attrs.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const titleMatch = attrs.match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      results.push({
        index: m.index,
        length: m[0].length,
        alt: altMatch?.[1] ?? altMatch?.[2] ?? '',
        src,
        title: titleMatch?.[1] ?? titleMatch?.[2],
      });
    }
  }
  return results;
}

interface ImageWidgetCtx {
  view: EditorView;
  alt: string;
  src: string;
  title?: string;
  from: number;
  to: number;
  isStandaloneLine: boolean;
  isBelowActiveLine: boolean;
  destroyed: boolean;
}

class InlineImageWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly src: string,
    readonly title: string | undefined,
    readonly from: number,
    readonly to: number,
    readonly isStandaloneLine: boolean,
    readonly isBelowActiveLine = false
  ) {
    super();
  }

  eq(other: InlineImageWidget): boolean {
    return (
      other.alt === this.alt &&
      other.src === this.src &&
      other.title === this.title &&
      other.isStandaloneLine === this.isStandaloneLine &&
      other.isBelowActiveLine === this.isBelowActiveLine
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const card = document.createElement('span');
    card.className = this.isBelowActiveLine
      ? 'cm-nn-image-card cm-nn-image-card-below'
      : this.isStandaloneLine
      ? 'cm-nn-image-card cm-nn-image-card-block'
      : 'cm-nn-image-card cm-nn-image-card-inline';

    const ctx: ImageWidgetCtx = {
      view,
      alt: this.alt,
      src: this.src,
      title: this.title,
      from: this.from,
      to: this.to,
      isStandaloneLine: this.isStandaloneLine,
      isBelowActiveLine: this.isBelowActiveLine,
      destroyed: false,
    };
    (card as unknown as { __nnImgCtx?: ImageWidgetCtx }).__nnImgCtx = ctx;

    const getCtx = () =>
      (card as unknown as { __nnImgCtx?: ImageWidgetCtx }).__nnImgCtx || ctx;

    const img = document.createElement('img');
    img.className = 'cm-nn-image-img';
    img.alt = this.alt || 'image';
    if (this.title) img.title = this.title;
    img.loading = 'lazy';

    const statusBadge = document.createElement('span');
    statusBadge.className = 'cm-nn-image-status';
    statusBadge.style.display = 'none';

    const hoverBar = document.createElement('span');
    hoverBar.className = 'cm-nn-image-hoverbar';

    const labelSpan = document.createElement('span');
    labelSpan.className = 'cm-nn-image-label';
    labelSpan.textContent = this.alt && this.alt !== 'image' ? this.alt : 'Image';
    hoverBar.appendChild(labelSpan);

    const btnWrap = document.createElement('span');
    btnWrap.className = 'cm-nn-image-btns';

    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'cm-nn-image-btn cm-nn-image-btn-zoom';
    zoomBtn.title = 'Expand / Zoom image';
    zoomBtn.setAttribute('aria-label', 'Expand / Zoom image');
    zoomBtn.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block;vertical-align:-1px;margin-right:3px"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>Zoom';
    zoomBtn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
    });
    zoomBtn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      const c = getCtx();
      const resolvedSrc = img.currentSrc || img.src;
      if (!resolvedSrc) return;
      c.view.dom.dispatchEvent(
        new CustomEvent('notenotes:open-image-lightbox', {
          bubbles: true,
          detail: {
            src: resolvedSrc,
            alt: c.alt || undefined,
            title: c.title || undefined,
            naturalWidth: img.naturalWidth || undefined,
            naturalHeight: img.naturalHeight || undefined,
          },
        })
      );
    });
    btnWrap.appendChild(zoomBtn);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cm-nn-image-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.title = 'Copy Markdown image link';
    copyBtn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      const c = getCtx();
      const snippet = `![${c.alt}](${c.src})`;
      void navigator.clipboard?.writeText(snippet);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => {
        copyBtn.textContent = 'Copy';
      }, 1400);
    });
    btnWrap.appendChild(copyBtn);

    if (!this.isBelowActiveLine) {
      const rawBtn = document.createElement('button');
      rawBtn.type = 'button';
      rawBtn.className = 'cm-nn-image-btn';
      rawBtn.textContent = '</> Raw';
      rawBtn.title = 'Show raw Markdown syntax';
      rawBtn.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
        const c = getCtx();
        c.view.focus();
        c.view.dispatch({
          selection: { anchor: Math.min(c.from, c.view.state.doc.length) },
        });
      });
      btnWrap.appendChild(rawBtn);
    }

    if (!view.state.readOnly) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'cm-nn-image-btn cm-nn-image-btn-danger';
      removeBtn.textContent = 'Remove';
      removeBtn.title = 'Remove image from note';
      removeBtn.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
        const c = getCtx();
        if (c.view.state.readOnly) return;
        const doc = c.view.state.doc;
        let delFrom = Math.max(0, Math.min(c.from, doc.length));
        let delTo = Math.max(delFrom, Math.min(c.to, doc.length));
        if (c.isStandaloneLine) {
          const line = doc.lineAt(delFrom);
          delFrom = line.from;
          delTo = line.to < doc.length ? line.to + 1 : line.to;
        }
        c.view.focus();
        c.view.dispatch({
          changes: { from: delFrom, to: delTo, insert: '' },
          selection: { anchor: delFrom },
        });
      });
      btnWrap.appendChild(removeBtn);
    }

    hoverBar.appendChild(btnWrap);

    img.addEventListener('dblclick', e => {
      e.preventDefault();
      e.stopPropagation();
      const c = getCtx();
      c.view.focus();
      c.view.dispatch({
        selection: { anchor: Math.min(c.from, c.view.state.doc.length) },
      });
    });

    img.addEventListener('load', () => {
      statusBadge.style.display = 'none';
      img.style.display = 'block';
      if (card.isConnected) {
        getCtx().view.requestMeasure();
      }
    });

    img.addEventListener('error', () => {
      img.style.display = 'none';
      statusBadge.style.display = 'inline-flex';
      statusBadge.textContent = `Missing image${this.alt ? ` (${this.alt})` : ''}`;
      if (card.isConnected) {
        getCtx().view.requestMeasure();
      }
    });

    card.appendChild(img);
    card.appendChild(statusBadge);
    card.appendChild(hoverBar);

    const trimmedSrc = (this.src || '').trim();
    const imageId = extractImageIdFromUri(trimmedSrc);
    if (imageId) {
      const cached = getCachedImageObjectUrl(imageId);
      if (cached) {
        img.src = cached;
        img.style.display = 'block';
      } else {
        img.style.display = 'none';
        statusBadge.style.display = 'inline-flex';
        statusBadge.textContent = 'Loading image…';
        void resolveImageUrl(trimmedSrc)
          .then(resolved => {
            if (ctx.destroyed) return;
            if (resolved) {
              img.src = resolved;
              img.style.display = 'block';
            } else {
              img.style.display = 'none';
              statusBadge.style.display = 'inline-flex';
              statusBadge.textContent = `Missing local image${this.alt ? ` (${this.alt})` : ''}`;
              if (card.isConnected) {
                getCtx().view.requestMeasure();
              }
            }
          })
          .catch(() => {
            if (ctx.destroyed) return;
            img.style.display = 'none';
            statusBadge.style.display = 'inline-flex';
            statusBadge.textContent = `Missing local image${this.alt ? ` (${this.alt})` : ''}`;
            if (card.isConnected) {
              getCtx().view.requestMeasure();
            }
          });
      }
    } else if (isAllowedDirectImageUri(trimmedSrc)) {
      img.src = trimmedSrc;
      img.style.display = 'block';
    } else {
      img.style.display = 'none';
      statusBadge.style.display = 'inline-flex';
      statusBadge.textContent = `Unsupported image URI (${trimmedSrc})`;
    }

    return card;
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const existing = (dom as unknown as { __nnImgCtx?: ImageWidgetCtx }).__nnImgCtx;
    if (!existing) return false;
    existing.view = view;
    existing.from = this.from;
    existing.to = this.to;
    existing.destroyed = false;
    return true;
  }

  destroy(dom: HTMLElement): void {
    const existing = (dom as unknown as { __nnImgCtx?: ImageWidgetCtx }).__nnImgCtx;
    if (existing) {
      existing.destroyed = true;
    }
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function getActiveCursorLines(view: EditorView): Set<number> {
  const activeLines = new Set<number>();
  const doc = view.state.doc;
  for (const range of view.state.selection.ranges) {
    const startLine = doc.lineAt(range.from).number;
    const endLine = doc.lineAt(range.to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      activeLines.add(ln);
    }
  }
  return activeLines;
}

interface OccupiedSpan {
  from: number;
  to: number;
}

function overlaps(spans: OccupiedSpan[], from: number, to: number): boolean {
  return spans.some(s => from < s.to && to > s.from);
}

function addInlineDecorations(
  lineFrom: number,
  text: string,
  startOffset: number,
  ranges: Range<Decoration>[]
) {
  const occupied: OccupiedSpan[] = [];

  // 1. Inline code (`...`) first so delimiters inside code aren't parsed as formatting
  const codeRe = /`([^`\n]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = codeRe.exec(text)) !== null) {
    if (m.index < startOffset) continue;
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    occupied.push({ from: absFrom, to: absTo });
    ranges.push(Decoration.replace({}).range(absFrom, absFrom + 1));
    ranges.push(Decoration.mark({ class: 'cm-nn-inline-code' }).range(absFrom + 1, absTo - 1));
    ranges.push(Decoration.replace({}).range(absTo - 1, absTo));
  }

  // 2. Inline Markdown & HTML Images mixed with text
  for (const imgMatch of extractImageMatchesFromLine(text)) {
    if (imgMatch.index < startOffset) continue;
    const absFrom = lineFrom + imgMatch.index;
    const absTo = absFrom + imgMatch.length;
    if (overlaps(occupied, absFrom, absTo)) continue;
    occupied.push({ from: absFrom, to: absTo });
    ranges.push(
      Decoration.replace({
        widget: new InlineImageWidget(imgMatch.alt, imgMatch.src, imgMatch.title, absFrom, absTo, false),
      }).range(absFrom, absTo)
    );
  }

  // 3. Bold (**...**)
  const boldRe = /\*\*([^*\n]+?)\*\*/g;
  while ((m = boldRe.exec(text)) !== null) {
    if (m.index < startOffset) continue;
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    if (overlaps(occupied, absFrom, absTo)) continue;
    occupied.push({ from: absFrom, to: absTo });
    ranges.push(Decoration.replace({}).range(absFrom, absFrom + 2));
    ranges.push(Decoration.mark({ class: 'cm-nn-strong' }).range(absFrom + 2, absTo - 2));
    ranges.push(Decoration.replace({}).range(absTo - 2, absTo));
  }

  // 4. Italic (*...* excluding **)
  const italicRe = /(?<!\*)\*([^*\n]+?)\*(?!\*)/g;
  while ((m = italicRe.exec(text)) !== null) {
    if (m.index < startOffset) continue;
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    if (overlaps(occupied, absFrom, absTo)) continue;
    occupied.push({ from: absFrom, to: absTo });
    ranges.push(Decoration.replace({}).range(absFrom, absFrom + 1));
    ranges.push(Decoration.mark({ class: 'cm-nn-em' }).range(absFrom + 1, absTo - 1));
    ranges.push(Decoration.replace({}).range(absTo - 1, absTo));
  }

  // 5. Strikethrough (~~...~~)
  const strikeRe = /~~([^~\n]+?)~~/g;
  while ((m = strikeRe.exec(text)) !== null) {
    if (m.index < startOffset) continue;
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    if (overlaps(occupied, absFrom, absTo)) continue;
    occupied.push({ from: absFrom, to: absTo });
    ranges.push(Decoration.replace({}).range(absFrom, absFrom + 2));
    ranges.push(Decoration.mark({ class: 'cm-nn-strike' }).range(absFrom + 2, absTo - 2));
    ranges.push(Decoration.replace({}).range(absTo - 2, absTo));
  }

  // 6. Highlight (==...==)
  const hlRe = /==([^=\n]+?)==/g;
  while ((m = hlRe.exec(text)) !== null) {
    if (m.index < startOffset) continue;
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    if (overlaps(occupied, absFrom, absTo)) continue;
    occupied.push({ from: absFrom, to: absTo });
    ranges.push(Decoration.replace({}).range(absFrom, absFrom + 2));
    ranges.push(Decoration.mark({ class: 'cm-nn-highlight' }).range(absFrom + 2, absTo - 2));
    ranges.push(Decoration.replace({}).range(absTo - 2, absTo));
  }

  // 7. WikiLinks ([[Title]])
  const wikiRe = /\[\[([^\]\n]+?)\]\]/g;
  while ((m = wikiRe.exec(text)) !== null) {
    if (m.index < startOffset) continue;
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    if (overlaps(occupied, absFrom, absTo)) continue;
    occupied.push({ from: absFrom, to: absTo });
    ranges.push(Decoration.replace({}).range(absFrom, absFrom + 2));
    ranges.push(Decoration.mark({ class: 'cm-nn-wikilink' }).range(absFrom + 2, absTo - 2));
    ranges.push(Decoration.replace({}).range(absTo - 2, absTo));
  }

  // 8. Markdown links ([label](url)) - ignore images (![alt](url))
  const linkRe = /(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g;
  while ((m = linkRe.exec(text)) !== null) {
    if (m.index < startOffset) continue;
    const absFrom = lineFrom + m.index;
    const absTo = absFrom + m[0].length;
    if (overlaps(occupied, absFrom, absTo)) continue;
    occupied.push({ from: absFrom, to: absTo });
    const labelEnd = absFrom + 1 + m[1].length;
    ranges.push(Decoration.replace({}).range(absFrom, absFrom + 1));
    ranges.push(Decoration.mark({ class: 'cm-nn-link' }).range(absFrom + 1, labelEnd));
    ranges.push(Decoration.replace({}).range(labelEnd, absTo));
  }
}

interface FenceInfo {
  openLine: number;
  closeLine: number | null;
  lang: string;
  codeText: string;
}

function scanFences(doc: Text, upToLine: number): Map<number, FenceInfo> {
  const lineToFence = new Map<number, FenceInfo>();
  let current: { openLine: number; lang: string; lines: string[] } | null = null;

  for (let ln = 1; ln <= doc.lines; ln++) {
    const trimmed = doc.line(ln).text.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      if (!current) {
        const lang = trimmed.slice(3).trim();
        current = { openLine: ln, lang, lines: [] };
      } else {
        const info: FenceInfo = {
          openLine: current.openLine,
          closeLine: ln,
          lang: current.lang,
          codeText: current.lines.join('\n'),
        };
        for (let k = current.openLine; k <= ln; k++) {
          lineToFence.set(k, info);
        }
        current = null;
        if (ln >= upToLine) break;
      }
    } else if (current) {
      current.lines.push(doc.line(ln).text);
    } else if (ln > upToLine) {
      break;
    }
  }

  if (current) {
    const info: FenceInfo = {
      openLine: current.openLine,
      closeLine: null,
      lang: current.lang,
      codeText: current.lines.join('\n'),
    };
    for (let k = current.openLine; k <= doc.lines; k++) {
      lineToFence.set(k, info);
    }
  }

  return lineToFence;
}

function buildLiveMarkdownDecorations(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const doc = view.state.doc;
  const activeLines = getActiveCursorLines(view);

  const tableState = view.state.field(tableField, false);
  const replacedTableRanges = (tableState?.tables || []).filter(
    t => !(tableState?.rawRange && tableState.rawRange.from <= t.to && tableState.rawRange.to >= t.from)
  );
  const rawTableHeaderLines = new Set<number>();
  if (tableState?.rawRange) {
    for (const t of tableState.tables) {
      if (tableState.rawRange.from <= t.to && tableState.rawRange.to >= t.from) {
        rawTableHeaderLines.add(doc.lineAt(t.from).number);
      }
    }
  }

  const isInsideReplacedTable = (lineFrom: number, lineTo: number) =>
    replacedTableRanges.some(t => lineFrom >= t.from && lineTo <= t.to);

  const lastVisiblePos = view.visibleRanges.reduce((max, r) => Math.max(max, r.to), 0);
  const lastVisibleLine = doc.lineAt(Math.min(lastVisiblePos, doc.length)).number;

  const visibleLineSet = new Set<number>();
  for (const r of view.visibleRanges) {
    const startLn = doc.lineAt(r.from).number;
    const endLn = doc.lineAt(r.to).number;
    for (let ln = startLn; ln <= endLn; ln++) {
      visibleLineSet.add(ln);
    }
  }

  const fenceMap = scanFences(doc, lastVisibleLine);

  for (const ln of visibleLineSet) {
    if (ln < 1 || ln > doc.lines) continue;
    const line = doc.line(ln);
    if (isInsideReplacedTable(line.from, line.to)) continue;

    // Show "⊞ Grid View" pill on raw-mode table header lines
    if (rawTableHeaderLines.has(ln) && tableState?.rawRange) {
      ranges.push(
        Decoration.widget({
          widget: new TableGridToggleWidget(tableState.rawRange.from, tableState.rawRange.to),
          side: 1,
        }).range(line.to)
      );
      continue;
    }

    const fence = fenceMap.get(ln);
    if (fence) {
      if (ln === fence.openLine) {
        ranges.push(Decoration.line({ class: 'cm-nn-codeblock-line cm-nn-codeblock-open' }).range(line.from));
        if (!activeLines.has(ln)) {
          ranges.push(
            Decoration.replace({
              widget: new CodeFenceHeaderWidget(fence.lang, fence.codeText, line.from),
            }).range(line.from, line.to)
          );
        }
      } else if (fence.closeLine === ln) {
        ranges.push(Decoration.line({ class: 'cm-nn-codeblock-line cm-nn-codeblock-close' }).range(line.from));
        if (!activeLines.has(ln)) {
          ranges.push(
            Decoration.replace({
              widget: new CodeFenceFooterWidget(),
            }).range(line.from, line.to)
          );
        }
      } else {
        ranges.push(Decoration.line({ class: 'cm-nn-codeblock-line' }).range(line.from));
      }
      continue;
    }

    const text = line.text;

    // Blockquotes (> quote): always display left accent bar even when editing
    const quoteMatch = text.match(/^(\s*>\s?)(.*)$/);
    if (quoteMatch) {
      ranges.push(Decoration.line({ class: 'cm-nn-quote-line' }).range(line.from));
      if (!activeLines.has(ln)) {
        const markerLen = quoteMatch[1].length;
        if (markerLen > 0) {
          ranges.push(Decoration.replace({}).range(line.from, line.from + markerLen));
        }
        const calloutMatch = quoteMatch[2].match(/^(\[![A-Z]+\])/);
        if (calloutMatch) {
          const tagFrom = line.from + markerLen;
          ranges.push(
            Decoration.mark({ class: 'cm-nn-callout-tag' }).range(tagFrom, tagFrom + calloutMatch[1].length)
          );
        }
        addInlineDecorations(line.from, text, markerLen, ranges);
      } else {
        for (const imgMatch of extractImageMatchesFromLine(text)) {
          const absFrom = line.from + imgMatch.index;
          const absTo = absFrom + imgMatch.length;
          ranges.push(
            Decoration.widget({
              widget: new InlineImageWidget(imgMatch.alt, imgMatch.src, imgMatch.title, absFrom, absTo, true, true),
              side: 1,
            }).range(line.to)
          );
        }
      }
      continue;
    }

    // Active cursor line reveals raw Markdown syntax, while still showing any image previews below the line
    if (activeLines.has(ln)) {
      const lineImgs = extractImageMatchesFromLine(text);
      for (const imgMatch of lineImgs) {
        const absFrom = line.from + imgMatch.index;
        const absTo = absFrom + imgMatch.length;
        const standalone =
          lineImgs.length === 1 &&
          text.slice(0, imgMatch.index).trim() === '' &&
          text.slice(imgMatch.index + imgMatch.length).trim() === '';
        ranges.push(
          Decoration.widget({
            widget: new InlineImageWidget(imgMatch.alt, imgMatch.src, imgMatch.title, absFrom, absTo, standalone, true),
            side: 1,
          }).range(line.to)
        );
      }
      continue;
    }

    // Horizontal rules (---, ***, ___)
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(text)) {
      ranges.push(
        Decoration.replace({
          widget: new HrDividerWidget(),
        }).range(line.from, line.to)
      );
      continue;
    }

    // Standalone image line: ![alt](src) or <img src="..." />
    const lineImgs = extractImageMatchesFromLine(text);
    if (
      lineImgs.length === 1 &&
      text.slice(0, lineImgs[0].index).trim() === '' &&
      text.slice(lineImgs[0].index + lineImgs[0].length).trim() === ''
    ) {
      const onlyImg = lineImgs[0];
      ranges.push(
        Decoration.replace({
          widget: new InlineImageWidget(
            onlyImg.alt,
            onlyImg.src,
            onlyImg.title,
            line.from,
            line.to,
            true
          ),
        }).range(line.from, line.to)
      );
      continue;
    }

    // Headings (# .. ######)
    const headingMatch = text.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const prefixLen = level + 1;
      const cls = level === 1 ? 'cm-nn-h1' : level === 2 ? 'cm-nn-h2' : 'cm-nn-h3';
      ranges.push(Decoration.replace({}).range(line.from, line.from + prefixLen));
      if (line.to > line.from + prefixLen) {
        ranges.push(Decoration.mark({ class: cls }).range(line.from + prefixLen, line.to));
      }
      addInlineDecorations(line.from, text, prefixLen, ranges);
      continue;
    }

    // Task checkboxes (- [ ] or - [x])
    const taskMatch = text.match(/^(\s*)([-*+]\s+)(\[[ xX]\])(\s*)(.*)$/);
    if (taskMatch) {
      const indentLen = taskMatch[1].length;
      const bulletLen = taskMatch[2].length;
      const bracketFrom = line.from + indentLen + bulletLen;
      const bracketTo = bracketFrom + 3;
      const checked = taskMatch[3].toLowerCase() === '[x]';

      ranges.push(Decoration.replace({}).range(line.from + indentLen, bracketFrom));
      ranges.push(
        Decoration.replace({
          widget: new TaskCheckboxWidget(checked, bracketFrom, bracketTo),
        }).range(bracketFrom, bracketTo)
      );

      const contentOffset = indentLen + bulletLen + 3 + taskMatch[4].length;
      if (checked && line.to > line.from + contentOffset) {
        ranges.push(Decoration.mark({ class: 'cm-nn-task-done' }).range(line.from + contentOffset, line.to));
      }
      addInlineDecorations(line.from, text, contentOffset, ranges);
      continue;
    }

    // Unordered bullet lists (- item, * item, + item)
    const bulletMatch = text.match(/^(\s*)([-*+])(\s+)(.*)$/);
    if (bulletMatch) {
      const indentLen = bulletMatch[1].length;
      const depth = Math.floor(indentLen / 2);
      const markerFrom = line.from + indentLen;
      const markerTo = markerFrom + bulletMatch[2].length;
      ranges.push(
        Decoration.replace({
          widget: new BulletWidget(depth),
        }).range(markerFrom, markerTo)
      );
      const contentOffset = indentLen + bulletMatch[2].length + bulletMatch[3].length;
      addInlineDecorations(line.from, text, contentOffset, ranges);
      continue;
    }

    // Ordered list marker styling (1. item)
    const orderedMatch = text.match(/^(\s*)(\d+[.)])(\s+)(.*)$/);
    if (orderedMatch) {
      const indentLen = orderedMatch[1].length;
      const markerFrom = line.from + indentLen;
      const markerTo = markerFrom + orderedMatch[2].length;
      ranges.push(Decoration.mark({ class: 'cm-nn-ordered-marker' }).range(markerFrom, markerTo));
      const contentOffset = indentLen + orderedMatch[2].length + orderedMatch[3].length;
      addInlineDecorations(line.from, text, contentOffset, ranges);
      continue;
    }

    // Normal inline formatting
    addInlineDecorations(line.from, text, 0, ranges);
  }

  return Decoration.set(ranges, true);
}

const liveMarkdownPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildLiveMarkdownDecorations(view);
    }

    update(update: ViewUpdate) {
      const rawToggled = update.transactions.some(tr =>
        tr.effects.some(eff => eff.is(setRawTableEffect))
      );
      if (update.docChanged || update.selectionSet || update.viewportChanged || rawToggled) {
        this.decorations = buildLiveMarkdownDecorations(update.view);
      }
    }
  },
  {
    decorations: v => v.decorations,
  }
);

export const liveMarkdownExtension: Extension = [tableField, liveMarkdownPlugin];
