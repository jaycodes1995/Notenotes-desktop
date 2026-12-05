import React, { useEffect, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  remarkJoplinExtensions,
  remarkSoftLineBreaks,
} from '../services/markdownTools';
import {
  extractImageIdFromUri,
  getCachedImageObjectUrl,
  resolveImageUrl,
} from '../services/storage/imageStore';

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

const MarkdownImage: React.FC<React.ImgHTMLAttributes<HTMLImageElement>> = ({
  src,
  alt,
  title,
  className,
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
    <img
      src={resolvedSrc}
      alt={alt || 'image'}
      title={title}
      loading="lazy"
      onError={() => setStatus('missing')}
      className={className || 'max-w-full rounded-lg border border-zinc-800/80 my-3 shadow-md'}
      {...props}
    />
  );
};

export interface MarkdownPreviewProps {
  content: string;
  compact?: boolean;
  className?: string;
  onToggleCheckbox?: (checkboxIndex: number) => void;
  onSelectWikiLink?: (title: string) => void;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({
  content,
  compact = false,
  className = '',
  onToggleCheckbox,
  onSelectWikiLink,
}) => {
  let checkboxRenderIdx = 0;

  return (
    <div
      className={`markdown-preview ${compact ? 'markdown-preview-compact' : ''} ${className}`.trim()}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkJoplinExtensions, remarkSoftLineBreaks]}
        urlTransform={allowLocalImageUrlTransform}
        components={{
          img: MarkdownImage,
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
              <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                {children}
              </a>
            );
          },
          input: ({ node: _node, ...props }) => {
            if (props.type === 'checkbox') {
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
        {content}
      </ReactMarkdown>
    </div>
  );
};
