import { EditorView } from '@codemirror/view';

export function isLineInsideFence(view: EditorView, lineNumber: number): boolean {
  let inFence = false;
  for (let ln = 1; ln < lineNumber; ln++) {
    const trimmed = view.state.doc.line(ln).text.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
    }
  }
  return inFence;
}

export function handleSmartListEnter(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const doc = view.state.doc;
  const fromLine = doc.lineAt(sel.from);
  const toLine = sel.empty ? fromLine : doc.lineAt(sel.to);

  // Let multi-line selections behave as a standard deletion/newline
  if (fromLine.number !== toLine.number) return false;
  if (isLineInsideFence(view, fromLine.number)) return false;

  const lineText = fromLine.text;
  const beforeCursor = view.state.sliceDoc(fromLine.from, sel.from);
  const afterCursor = view.state.sliceDoc(sel.to, fromLine.to);

  // 1. Exit list cleanly when pressing Enter on an empty bullet, task, or ordered item
  if (sel.empty && afterCursor.trim() === '' && /^(\s*)(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s*$/.test(beforeCursor)) {
    view.dispatch({
      changes: { from: fromLine.from, to: fromLine.to, insert: '' },
      selection: { anchor: fromLine.from },
      scrollIntoView: true,
    });
    return true;
  }

  // 2. Task checkbox continuation (- [ ] item or * [x] item -> next line has unchecked [ ])
  const taskPrefix = beforeCursor.match(/^(\s*)([-*+])\s+\[[ xX]\]\s+/);
  if (taskPrefix) {
    const indent = taskPrefix[1];
    const marker = taskPrefix[2];
    const nextInsert = `\n${indent}${marker} [ ] `;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: nextInsert },
      selection: { anchor: sel.from + nextInsert.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 3. Unordered bullet continuation (- item, * item, + item)
  const bulletPrefix = beforeCursor.match(/^(\s*)([-*+])\s+/);
  if (bulletPrefix) {
    const indent = bulletPrefix[1];
    const marker = bulletPrefix[2];
    const nextInsert = `\n${indent}${marker} `;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: nextInsert },
      selection: { anchor: sel.from + nextInsert.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 4. Ordered list continuation (1. item, 2) item)
  const orderedPrefix = beforeCursor.match(/^(\s*)(\d+)([.)])\s+/);
  if (orderedPrefix) {
    const indent = orderedPrefix[1];
    const num = parseInt(orderedPrefix[2], 10);
    const punct = orderedPrefix[3];
    const nextInsert = `\n${indent}${num + 1}${punct} `;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: nextInsert },
      selection: { anchor: sel.from + nextInsert.length },
      scrollIntoView: true,
    });
    return true;
  }

  // Handle Enter pressed directly after prefix with no trailing text (extra safeguard)
  if (sel.empty && /^(\s*)(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s*$/.test(lineText)) {
    const prefixEndMatch = lineText.match(/^(\s*(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s*)/);
    const prefixEnd = fromLine.from + (prefixEndMatch ? prefixEndMatch[1].length : 0);
    if (sel.head >= prefixEnd) {
      view.dispatch({
        changes: { from: fromLine.from, to: fromLine.to, insert: '' },
        selection: { anchor: fromLine.from },
        scrollIntoView: true,
      });
      return true;
    }
  }

  return false;
}

export function handleSmartTabIndent(view: EditorView, isShift: boolean): boolean {
  const sel = view.state.selection.main;
  const doc = view.state.doc;
  const startLine = doc.lineAt(sel.from).number;
  const endLine = doc.lineAt(sel.to).number;

  const changes: { from: number; to: number; insert: string }[] = [];
  let anchorDelta = 0;
  let headDelta = 0;

  for (let ln = startLine; ln <= endLine; ln++) {
    const line = doc.line(ln);
    if (isShift) {
      const m = line.text.match(/^(\t| {1,2})/);
      if (m) {
        const removeLen = m[0].length;
        changes.push({ from: line.from, to: line.from + removeLen, insert: '' });
        if (ln === startLine) {
          anchorDelta -= Math.min(removeLen, Math.max(0, sel.from - line.from));
        }
        headDelta -=
          ln === endLine ? Math.min(removeLen, Math.max(0, sel.to - line.from)) : removeLen;
      }
    } else {
      changes.push({ from: line.from, to: line.from, insert: '  ' });
      if (ln === startLine) anchorDelta += 2;
      headDelta += 2;
    }
  }

  if (changes.length === 0) return true;

  const nextAnchor = Math.max(0, sel.anchor + (sel.anchor <= sel.head ? anchorDelta : headDelta));
  const nextHead = Math.max(0, sel.head + (sel.anchor <= sel.head ? headDelta : anchorDelta));

  view.dispatch({
    changes,
    selection: { anchor: nextAnchor, head: nextHead },
  });
  return true;
}
