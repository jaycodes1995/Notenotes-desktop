import React, { useEffect, useRef, useState } from 'react';

interface ResizeHandleProps {
  onDragStart?: () => void;
  onDrag: (deltaX: number, clientX: number) => void;
  onDoubleClick?: () => void;
  title?: string;
  ariaLabel?: string;
  className?: string;
  variant?: 'seam' | 'divider';
}

export const ResizeHandle: React.FC<ResizeHandleProps> = ({
  onDragStart,
  onDrag,
  onDoubleClick,
  title = 'Drag to resize · Double-click to reset',
  ariaLabel = 'Resize pane',
  className = '',
  variant = 'seam',
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onDragRef = useRef(onDrag);
  const onDragStartRef = useRef(onDragStart);

  onDragRef.current = onDrag;
  onDragStartRef.current = onDragStart;

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();

    cleanupRef.current?.();

    const startX = e.clientX;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;

    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    setIsDragging(true);
    onDragStartRef.current?.();

    const handleMouseMove = (moveEvent: MouseEvent) => {
      onDragRef.current(moveEvent.clientX - startX, moveEvent.clientX);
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

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      title={title}
      onMouseDown={handleMouseDown}
      onDoubleClick={onDoubleClick}
      className={`hidden md:flex shrink-0 cursor-col-resize select-none items-center justify-center group z-20 ${
        variant === 'seam'
          ? 'w-1 -mx-[2px] relative bg-transparent'
          : 'w-1 bg-zinc-800/70 hover:bg-cyan-500/30 transition-colors'
      } ${className}`}
    >
      <div
        className={`h-full transition-colors ${
          variant === 'seam' ? 'w-[2px]' : 'w-[2px]'
        } ${
          isDragging
            ? 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.55)]'
            : 'bg-transparent group-hover:bg-cyan-500/70'
        }`}
      />
    </div>
  );
};
