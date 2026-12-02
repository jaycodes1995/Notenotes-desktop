import { useCallback, useEffect, useState } from 'react';

export const PANE_WIDTHS_STORAGE_KEY = 'notenotes_pane_widths_v1';

export interface PaneWidths {
  sidebarWidth: number;
  noteListWidth: number;
  inspectorWidth: number;
  splitRatio: number;
}

export const DEFAULT_PANE_WIDTHS: PaneWidths = {
  sidebarWidth: 240,
  noteListWidth: 300,
  inspectorWidth: 280,
  splitRatio: 50,
};

export const PANE_WIDTH_BOUNDS = {
  sidebarWidth: { min: 180, max: 450 },
  noteListWidth: { min: 220, max: 520 },
  inspectorWidth: { min: 220, max: 440 },
  splitRatio: { min: 25, max: 75 },
} as const;

export function clampPaneValue(
  key: keyof PaneWidths,
  value: number
): number {
  const bounds = PANE_WIDTH_BOUNDS[key];
  if (!Number.isFinite(value)) return DEFAULT_PANE_WIDTHS[key];
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(value * 10) / 10));
}

function loadSavedPaneWidths(): PaneWidths {
  if (typeof window === 'undefined') return DEFAULT_PANE_WIDTHS;
  try {
    const raw = window.localStorage.getItem(PANE_WIDTHS_STORAGE_KEY);
    if (!raw) return DEFAULT_PANE_WIDTHS;
    const parsed = JSON.parse(raw) as Partial<PaneWidths>;
    return {
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? clampPaneValue('sidebarWidth', parsed.sidebarWidth)
          : DEFAULT_PANE_WIDTHS.sidebarWidth,
      noteListWidth:
        typeof parsed.noteListWidth === 'number'
          ? clampPaneValue('noteListWidth', parsed.noteListWidth)
          : DEFAULT_PANE_WIDTHS.noteListWidth,
      inspectorWidth:
        typeof parsed.inspectorWidth === 'number'
          ? clampPaneValue('inspectorWidth', parsed.inspectorWidth)
          : DEFAULT_PANE_WIDTHS.inspectorWidth,
      splitRatio:
        typeof parsed.splitRatio === 'number'
          ? clampPaneValue('splitRatio', parsed.splitRatio)
          : DEFAULT_PANE_WIDTHS.splitRatio,
    };
  } catch {
    return DEFAULT_PANE_WIDTHS;
  }
}

export function usePaneWidths() {
  const [widths, setWidths] = useState<PaneWidths>(loadSavedPaneWidths);

  useEffect(() => {
    try {
      window.localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, JSON.stringify(widths));
    } catch {
      // Ignore storage quota errors
    }
  }, [widths]);

  const setSidebarWidth = useCallback((next: number) => {
    const clamped = Math.round(clampPaneValue('sidebarWidth', next));
    setWidths(prev => (prev.sidebarWidth === clamped ? prev : { ...prev, sidebarWidth: clamped }));
  }, []);

  const setNoteListWidth = useCallback((next: number) => {
    const clamped = Math.round(clampPaneValue('noteListWidth', next));
    setWidths(prev => (prev.noteListWidth === clamped ? prev : { ...prev, noteListWidth: clamped }));
  }, []);

  const setInspectorWidth = useCallback((next: number) => {
    const clamped = Math.round(clampPaneValue('inspectorWidth', next));
    setWidths(prev => (prev.inspectorWidth === clamped ? prev : { ...prev, inspectorWidth: clamped }));
  }, []);

  const setSplitRatio = useCallback((next: number) => {
    const clamped = clampPaneValue('splitRatio', next);
    setWidths(prev => (prev.splitRatio === clamped ? prev : { ...prev, splitRatio: clamped }));
  }, []);

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidth(DEFAULT_PANE_WIDTHS.sidebarWidth);
  }, [setSidebarWidth]);

  const resetNoteListWidth = useCallback(() => {
    setNoteListWidth(DEFAULT_PANE_WIDTHS.noteListWidth);
  }, [setNoteListWidth]);

  const resetInspectorWidth = useCallback(() => {
    setInspectorWidth(DEFAULT_PANE_WIDTHS.inspectorWidth);
  }, [setInspectorWidth]);

  const resetSplitRatio = useCallback(() => {
    setSplitRatio(DEFAULT_PANE_WIDTHS.splitRatio);
  }, [setSplitRatio]);

  return {
    widths,
    setSidebarWidth,
    setNoteListWidth,
    setInspectorWidth,
    setSplitRatio,
    resetSidebarWidth,
    resetNoteListWidth,
    resetInspectorWidth,
    resetSplitRatio,
  };
}
