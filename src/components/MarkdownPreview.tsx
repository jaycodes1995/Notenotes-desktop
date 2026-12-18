import React, { useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ZoomIn } from 'lucide-react';
import {
  remarkJoplinExtensions,
  remarkSoftLineBreaks,
} from '../services/markdownTools';
import {
  extractImageIdFromUri,
  getCachedImageObjectUrl,
  resolveImageUrl,
} from '../services/storage/imageStore';
import { ImageLightboxModal, LightboxImageInfo } from './ImageLightboxModal';
import { pluginManager, usePluginRuntime } from '../services/plugins/pluginManager';
import { isElectronEnvironment, openExternalUrl } from '../lib/updater';

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml);base64,/i;

export function allowLocalImageUrlTransform(url: string): string {
  const trimmed = (url || '').trim();
  if (
    trimmed.startsWith('notenotes-img://') ||
    trimmed.startsWith('blob:') ||
    SAFE_IMAGE_DATA_URL_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return defaultUrlTransform(url);
}

interface MarkdownImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  onOpenLightbox?: (info: LightboxImageInfo) => void;
}

const MarkdownImage: React.FC<MarkdownImageProps> = ({
  src,
  alt,
  title,
  className,
  onOpenLightbox,
  onClick,
  ...props
}) => {
  const imageId = extractImageIdFromUri(src);
  const [resolvedSrc, setResolvedSrc] = useState<string>(() => {
    if (!src) return '';
    if (imageId) return getCachedImageObjectUrl(imageId) || '';
    return src;
  });
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>(() => {
    if (!src) return 'missing';
    if (!imageId) return 'ready';
    return getCachedImageObjectUrl(imageId) ? 'ready' : 'loading';
  });

  useEffect(() => {
    let cancelled = false;
    if (!src) {
      setResolvedSrc('');
      setStatus('missing');
      return;
    }
    if (!imageId) {
      setResolvedSrc(src);
      setStatus('ready');
      return;
    }

    const cached = getCachedImageObjectUrl(imageId);
    if (cached) {
      setResolvedSrc(cached);
      setStatus('ready');
      return;
    }

    setStatus('loading');
    void resolveImageUrl(src)
      .then((url) => {
        if (cancelled) return;
        if (url) {
          setResolvedSrc(url);
          setStatus('ready');
        } else {
          setResolvedSrc('');
          setStatus('missing');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedSrc('');
          setStatus('missing');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [src, imageId]);

  if (status === 'loading') {
    return (
      <span className="inline-flex items-center gap-2 px-3 py-2 my-2 rounded-lg border border-zinc-800 bg-zinc-900/70 text-xs text-zinc-400">
        Loading image{alt ? `: ${alt}` : ''}...
      </span>
    );
  }

  if (status === 'missing' || !resolvedSrc) {
    return (
      <span className="inline-flex items-center gap-2 px-3 py-2 my-2 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-300">
        Missing local image{alt ? ` (${alt})` : ''}
      </span>
    );
  }

  return (
    <span className="relative inline-block group max-w-full my-3 align-middle">
      <img
        src={resolvedSrc}
        alt={alt || 'image'}
        title={title || 'Click to zoom'}
        loading="lazy"
        onError={() => setStatus('missing')}
        onClick={e => {
          onClick?.(e);
          if (e.defaultPrevented) return;
          onOpenLightbox?.({
            src: resolvedSrc,
            alt: alt || undefined,
            title: title || undefined,
            naturalWidth: e.currentTarget.naturalWidth || undefined,
            naturalHeight: e.currentTarget.naturalHeight || undefined,
          });
        }}
        className={
          className ||
          'max-w-full rounded-lg border border-zinc-800/80 shadow-md cursor-zoom-in transition group-hover:brightness-105'
        }
        {...props}
      />
      {onOpenLightbox && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-950/85 border border-zinc-700/80 text-[10px] font-medium text-zinc-200 shadow-lg backdrop-blur-sm"
        >
          <ZoomIn size={11} className="text-cyan-400" />
          <span>Zoom</span>
        </span>
      )}
    </span>
  );
};

export interface MarkdownPreviewProps {
  content: string;
  noteId?: string;
  noteTitle?: string;
  compact?: boolean;
  className?: string;
  onToggleCheckbox?: (checkboxIndex: number) => void;
  onToggleTableCheckbox?: (tableTaskIndex: number) => void;
  onSelectWikiLink?: (title: string) => void;
  onImageClick?: (info: LightboxImageInfo) => void;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({
  content,
  noteId,
  noteTitle,
  compact = false,
  className = '',
  onToggleCheckbox,
  onToggleTableCheckbox,
  onSelectWikiLink,
  onImageClick,
}) => {
  const [lightboxImage, setLightboxImage] = useState<LightboxImageInfo | null>(null);
  const pluginRuntime = usePluginRuntime();
  let checkboxRenderIdx = 0;

  const processedContent = useMemo(() => {
    if (
      !pluginRuntime.communityPluginsEnabled ||
      pluginRuntime.markdownPostProcessors.length === 0
    ) {
      return content;
    }
    return pluginManager.runMarkdownPostProcessors(content, {
      noteId,
      noteTitle,
      mode: 'preview',
    });
  }, [
    content,
    noteId,
    noteTitle,
    pluginRuntime.communityPluginsEnabled,
    pluginRuntime.markdownPostProcessors,
  ]);

  const handleOpenLightbox = (info: LightboxImageInfo) => {
    if (onImageClick) {
      onImageClick(info);
      return;
    }
    setLightboxImage(info);
  };

  return (
    <>
      <div
        className={`markdown-preview ${compact ? 'markdown-preview-compact' : ''} ${className}`.trim()}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkJoplinExtensions, remarkSoftLineBreaks]}
          urlTransform={allowLocalImageUrlTransform}
          components={{
            img: (imgProps) => (
              <MarkdownImage {...imgProps} onOpenLightbox={handleOpenLightbox} />
            ),
            table: ({ children, ...props }) => (
              <div className="markdown-preview-table-wrap">
                <table {...props}>{children}</table>
              </div>
            ),
            a: ({ href, children, ...props }) => {
              if (href?.startsWith('#wikilink:')) {
                const targetTitle = decodeURIComponent(href.slice('#wikilink:'.length));
                if (onSelectWikiLink) {
                  return (
                    <button
                      type="button"
                      onClick={() => onSelectWikiLink(targetTitle)}
                      className="markdown-preview-wikilink"
                    >
                      {children}
                    </button>
                  );
                }
                return <span className="markdown-preview-wikilink">{children}</span>;
              }
              return (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={e => {
                    if (href && isElectronEnvironment() && /^(?:https?:\/\/|mailto:|tel:)/i.test(href)) {
                      e.preventDefault();
                      void openExternalUrl(href);
                    }
                  }}
                  {...props}
                >
                  {children}
                </a>
              );
            },
            input: ({ node: _node, ...props }) => {
              if (props.type === 'checkbox') {
                const rawTableTaskIdx = (props as Record<string, unknown>)['data-table-task-idx'];
                if (rawTableTaskIdx !== undefined && rawTableTaskIdx !== null) {
                  const tableTaskIdx = Number(rawTableTaskIdx);
                  return (
                    <input
                      type="checkbox"
                      checked={Boolean(props.checked)}
                      readOnly={!onToggleTableCheckbox}
                      onChange={() => onToggleTableCheckbox?.(tableTaskIdx)}
                      className="markdown-preview-checkbox nn-preview-table-checkbox"
                    />
                  );
                }
                const currentTaskIdx = checkboxRenderIdx++;
                return (
                  <input
                    type="checkbox"
                    checked={Boolean(props.checked)}
                    readOnly={!onToggleCheckbox}
                    onChange={() => onToggleCheckbox?.(currentTaskIdx)}
                    className="markdown-preview-checkbox"
                  />
                );
              }
              return <input {...props} />;
            },
          }}
        >
          {processedContent}
        </ReactMarkdown>
      </div>
      {!onImageClick && (
        <ImageLightboxModal
          image={lightboxImage}
          onClose={() => setLightboxImage(null)}
        />
      )}
    </>
  );
};
