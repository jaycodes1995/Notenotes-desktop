import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, X, ZoomIn } from 'lucide-react';

export interface LightboxImageInfo {
  src: string;
  alt?: string;
  title?: string;
  naturalWidth?: number;
  naturalHeight?: number;
}

interface ImageLightboxModalProps {
  image: LightboxImageInfo | null;
  onClose: () => void;
}

function formatImageDisplayLabel(image: LightboxImageInfo): string {
  const cleanAlt = (image.alt || '').trim();
  if (cleanAlt && cleanAlt.toLowerCase() !== 'image') {
    return cleanAlt;
  }
  const cleanTitle = (image.title || '').trim();
  if (cleanTitle) {
    return cleanTitle;
  }
  const rawSrc = (image.src || '').trim();
  if (rawSrc && !rawSrc.startsWith('data:') && !rawSrc.startsWith('blob:')) {
    try {
      const noQuery = rawSrc.split('?')[0].split('#')[0];
      const lastSegment = noQuery.split('/').pop();
      if (lastSegment) return decodeURIComponent(lastSegment);
    } catch {
      // Fall back to default label
    }
  }
  return 'Image';
}

export const ImageLightboxModal: React.FC<ImageLightboxModalProps> = ({ image, onClose }) => {
  const [zoomMode, setZoomMode] = useState<'fit' | 'actual'>('fit');
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (!image) return;
    setZoomMode('fit');
    if (
      typeof image.naturalWidth === 'number' &&
      image.naturalWidth > 0 &&
      typeof image.naturalHeight === 'number' &&
      image.naturalHeight > 0
    ) {
      setDimensions({ width: image.naturalWidth, height: image.naturalHeight });
    } else {
      setDimensions(null);
    }
  }, [image]);

  useEffect(() => {
    if (!image) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [image, onClose]);

  if (!image || typeof document === 'undefined') {
    return null;
  }

  const label = formatImageDisplayLabel(image);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Image preview: ${label}`}
      onClick={e => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-[120] bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-4 select-none"
    >
      {/* Top Toolbar */}
      <div
        onClick={e => e.stopPropagation()}
        className="w-full max-w-6xl flex items-center justify-between gap-3 mb-3 px-3 py-2 rounded-xl bg-zinc-900/90 border border-zinc-700/80 shadow-xl"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ZoomIn size={15} className="text-cyan-400 shrink-0" />
          <span className="text-xs font-medium text-zinc-100 truncate" title={label}>
            {label}
          </span>
          {dimensions && (
            <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-[11px] font-mono text-zinc-300 shrink-0 tabular-nums">
              {dimensions.width} × {dimensions.height}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex items-center rounded-lg bg-zinc-950/90 border border-zinc-700/80 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setZoomMode('fit')}
              className={`px-2.5 py-1 rounded-md font-medium flex items-center gap-1 transition ${
                zoomMode === 'fit'
                  ? 'bg-cyan-600 text-white shadow-sm'
                  : 'text-zinc-300 hover:text-white'
              }`}
              title="Fit image inside viewport"
            >
              <Minimize2 size={12} />
              <span>Fit</span>
            </button>
            <button
              type="button"
              onClick={() => setZoomMode('actual')}
              className={`px-2.5 py-1 rounded-md font-medium flex items-center gap-1 transition ${
                zoomMode === 'actual'
                  ? 'bg-cyan-600 text-white shadow-sm'
                  : 'text-zinc-300 hover:text-white'
              }`}
              title="View full 100% actual pixel resolution"
            >
              <Maximize2 size={12} />
              <span>100%</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition"
            title="Close image viewer (Esc)"
            aria-label="Close image viewer"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Image Viewport */}
      <div
        onClick={e => {
          if (e.target === e.currentTarget) {
            onClose();
          }
        }}
        className={`flex-1 w-full flex items-center justify-center min-h-0 ${
          zoomMode === 'actual' ? 'overflow-auto' : 'overflow-hidden'
        }`}
      >
        <img
          src={image.src}
          alt={image.alt || label}
          title={zoomMode === 'fit' ? 'Click to view 100% actual size' : 'Click to fit viewport'}
          onClick={e => {
            e.stopPropagation();
            setZoomMode(prev => (prev === 'fit' ? 'actual' : 'fit'));
          }}
          onLoad={e => {
            const w = e.currentTarget.naturalWidth;
            const h = e.currentTarget.naturalHeight;
            if (w > 0 && h > 0) {
              setDimensions({ width: w, height: h });
            }
          }}
          className={
            zoomMode === 'fit'
              ? 'max-w-[92vw] max-h-[88vh] object-contain rounded-lg shadow-2xl border border-zinc-800/80 cursor-zoom-in select-none'
              : 'max-w-none max-h-none rounded-lg shadow-2xl border border-zinc-800/80 cursor-zoom-out select-none m-auto'
          }
        />
      </div>
    </div>,
    document.body
  );
};
