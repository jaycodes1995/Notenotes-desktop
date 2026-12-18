import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, GripVertical } from 'lucide-react';

interface NoteListSplitterProps {
  isOpen: boolean;
  width: number;
  onResize: (nextWidth: number) => void;
  onToggleOpen: () => void;
  onResetWidth?: () => void;
  collapseThreshold?: number;
  expandDragThreshold?: number;
  toggleShortcut?: string;
}

export const NoteListSplitter: React.FC<NoteListSplitterProps> = ({
  isOpen,
  width,
  onResize,
  onToggleOpen,
  onResetWidth,
  collapseThreshold = 140,
  expandDragThreshold = 48,
  toggleShortcut = 'Alt+L',
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const lastExpandedWidthRef = useRef<number>(Math.max(220, width));

  // Track latest props inside drag listeners
  const isOpenRef = useRef(isOpen);
  const widthRef = useRef(width);
  const onResizeRef = useRef(onResize);
  const onToggleOpenRef = useRef(onToggleOpen);
  isOpenRef.current = isOpen;
  widthRef.current = width;
  onResizeRef.current = onResize;
  onToggleOpenRef.current = onToggleOpen;

  useEffect(() => {
    if (isOpen && width >= 220) {
      lastExpandedWidthRef.current = width;
    }
  }, [isOpen, width]);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Ignore button click handled directly by collapse toggle button
    if ((e.target as HTMLElement).closest('button[data-splitter-toggle="true"]')) {
      return;
    }
    e.preventDefault();
    cleanupRef.current?.();

    const startX = e.clientX;
    const startOpen = isOpenRef.current;
    const startWidth = startOpen ? widthRef.current : lastExpandedWidthRef.current;
    let currentlyOpen = startOpen;
    let hasDragged = false;

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    setIsDragging(true);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      if (Math.abs(deltaX) >= 3) {
        hasDragged = true;
      }
      if (!hasDragged) return;

      if (startOpen) {
        const nextWidth = startWidth + deltaX;
        if (nextWidth < collapseThreshold) {
          if (currentlyOpen) {
            lastExpandedWidthRef.current = Math.max(220, startWidth);
            currentlyOpen = false;
            onToggleOpenRef.current();
          }
        } else {
          if (!currentlyOpen) {
            currentlyOpen = true;
            onToggleOpenRef.current();
          }
          onResizeRef.current(nextWidth);
        }
      } else {
        // Started collapsed — dragging right smoothly restores the note list
        if (deltaX >= expandDragThreshold) {
          if (!currentlyOpen) {
            currentlyOpen = true;
            onToggleOpenRef.current();
            const restored = Math.max(lastExpandedWidthRef.current, deltaX);
            onResizeRef.current(restored);
          } else {
            onResizeRef.current(Math.max(220, deltaX));
          }
        } else if (deltaX < 16 && currentlyOpen) {
          currentlyOpen = false;
          onToggleOpenRef.current();
        }
      }
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      setIsDragging(false);
      cleanupRef.current = null;
    };

    cleanupRef.current = cleanup;
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const handleToggleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!isOpen) {
      onResize(lastExpandedWidthRef.current);
    } else if (width >= 220) {
      lastExpandedWidthRef.current = width;
    }
    onToggleOpen();
  };

  const handleDoubleClick = () => {
    if (!isOpen) {
      onToggleOpen();
    }
    onResetWidth?.();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={isOpen ? 'Resize or collapse note list pane' : 'Expand note list pane'}
      aria-valuenow={isOpen ? width : 0}
      aria-valuemin={0}
      aria-valuemax={520}
      title={
        isOpen
          ? `Drag to resize note list (drag < ${collapseThreshold}px to collapse) · Double-click to reset`
          : `Drag right or click handle to expand note list (${toggleShortcut})`
      }
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      className="hidden md:flex relative shrink-0 w-[8px] -mx-[3px] cursor-col-resize select-none items-center justify-center group z-20"
    >
      {/* Crisp vertical divider line spanning header seam through full pane height */}
      <div
        className={`h-full transition-colors ${
          isDragging
            ? 'w-[2px] bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.55)]'
            : isOpen
            ? 'w-[1px] bg-zinc-800 group-hover:w-[2px] group-hover:bg-cyan-500/80'
            : 'w-[2px] bg-zinc-700/90 group-hover:bg-cyan-400'
        }`}
      />

      {/* Subtle top header-seam grip aligned with the 44px note-list header / tab bar border */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute top-[22px] -translate-y-1/2 flex items-center justify-center w-[10px] h-5 rounded-full transition-all ${
          isDragging
            ? 'bg-cyan-500/25 text-cyan-300 opacity-100'
            : 'bg-zinc-900/95 border border-zinc-700/80 text-zinc-500 group-hover:border-cyan-500/70 group-hover:text-cyan-300 opacity-80 group-hover:opacity-100'
        }`}
      >
        <GripVertical size={9} />
      </div>

      {/* Centered collapse / expand toggle button sitting directly on the divider seam */}
      <button
        type="button"
        data-splitter-toggle="true"
        onClick={handleToggleClick}
        aria-label={isOpen ? 'Collapse note list pane' : 'Expand note list pane'}
        title={
          isOpen
            ? `Collapse note list (${toggleShortcut})`
            : `Expand note list (${toggleShortcut})`
        }
        className={`absolute top-1/2 -translate-y-1/2 w-[16px] h-11 rounded-full border flex items-center justify-center cursor-pointer transition-all shadow-sm ${
          isDragging
            ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
            : isOpen
            ? 'bg-zinc-900 border-zinc-700/90 text-zinc-400 hover:bg-zinc-800 hover:border-cyan-500/70 hover:text-cyan-300 opacity-75 group-hover:opacity-100'
            : 'bg-zinc-900 border-cyan-500/50 text-cyan-300 hover:bg-cyan-500/20 hover:border-cyan-400 opacity-100'
        }`}
      >
        {isOpen ? <ChevronLeft size={11} /> : <ChevronRight size={11} />}
      </button>
    </div>
  );
};
