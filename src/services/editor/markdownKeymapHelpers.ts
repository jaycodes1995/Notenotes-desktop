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
  if (!sel.empty) return false;

  const line = view.state.doc.lineAt(sel.head);
  if (isLineInsideFence(view, line.number)) return false;

  const text = line.text;
  const cursorCol = sel.head - line.from;

  // 1. Task checkbox (- [ ] item or * [x] item)
  const taskMatch = text.match(/^(\s*)([-*+])\s+\[([ xX])\](?:\s+(.*))?$/);
  if (taskMatch) {
    const indent = taskMatch[1];
    const marker = taskMatch[2];
    const body = taskMatch[4] ?? '';
    const prefixMatch = text.match(/^(\s*[-*+]\s+\[[ xX]\]\s*)/);
    const prefixLen = prefixMatch ? prefixMatch[1].length : text.length;
    if (cursorCol < prefixLen && body.trim().length > 0) return false;

    if (body.trim() === '') {
      // Exit list cleanly by clearing the empty task prefix
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
      });
      return true;
    }

    const nextInsert = `\n${indent}${marker} [ ] `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: nextInsert },
      selection: { anchor: sel.head + nextInsert.length },
    });
    return true;
  }

  // 2. Unordered bullet (- item, * item, + item)
  const bulletMatch = text.match(/^(\s*)([-*+])(\s+)(.*)$/);
  if (bulletMatch) {
    const indent = bulletMatch[1];
    const marker = bulletMatch[2];
    const prefixLen = indent.length + marker.length + bulletMatch[3].length;
    const itemBody = bulletMatch[4];
    if (cursorCol < prefixLen && itemBody.trim().length > 0) return false;

    if (itemBody.trim() === '') {
      // Exit list cleanly by clearing the empty bullet prefix
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
      });
      return true;
    }

    const nextInsert = `\n${indent}${marker} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: nextInsert },
      selection: { anchor: sel.head + nextInsert.length },
    });
    return true;
  }

  // 3. Ordered list (1. item, 2) item)
  const orderedMatch = text.match(/^(\s*)(\d+)([.)])(\s+)(.*)$/);
  if (orderedMatch) {
    const indent = orderedMatch[1];
    const num = parseInt(orderedMatch[2], 10);
    const punct = orderedMatch[3];
    const prefixLen =
      indent.length + orderedMatch[2].length + punct.length + orderedMatch[4].length;
    const itemBody = orderedMatch[5];
    if (cursorCol < prefixLen && itemBody.trim().length > 0) return false;

    if (itemBody.trim() === '') {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
      });
      return true;
    }

    const nextInsert = `\n${indent}${num + 1}${punct} `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert: nextInsert },
      selection: { anchor: sel.head + nextInsert.length },
    });
    return true;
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
