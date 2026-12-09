import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { EditorFontFamily } from '../types/note';
import {
  EDITOR_FONTS,
  EditorFontDefinition,
  applyEditorTypography,
  getEditorFontDefinition,
  MONO_EDITOR_FONTS,
  SANS_EDITOR_FONTS,
  SERIF_EDITOR_FONTS,
} from '../services/fonts';

interface EditorTypographyMenuBarProps {
  value?: EditorFontFamily;
  onChange: (fontId: EditorFontFamily) => void;
}

export const EditorTypographyMenuBar: React.FC<EditorTypographyMenuBarProps> = ({
  value = 'system-sans',
  onChange,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hoveredFontId, setHoveredFontId] = useState<EditorFontFamily | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const savedFont = useMemo(() => getEditorFontDefinition(value), [value]);
  const latestSavedFontIdRef = useRef<EditorFontFamily>(savedFont.id);
  latestSavedFontIdRef.current = savedFont.id;

  const hoveredFont = useMemo(
    () => (hoveredFontId ? getEditorFontDefinition(hoveredFontId) : null),
    [hoveredFontId]
  );

  const normalizedQuery = query.trim().toLowerCase();

  const filteredSans = useMemo(() => {
    if (!normalizedQuery) return SANS_EDITOR_FONTS;
    return SANS_EDITOR_FONTS.filter(
      f =>
        f.label.toLowerCase().includes(normalizedQuery) ||
        f.description.toLowerCase().includes(normalizedQuery) ||
        'sans'.includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const filteredMono = useMemo(() => {
    if (!normalizedQuery) return MONO_EDITOR_FONTS;
    return MONO_EDITOR_FONTS.filter(
      f =>
        f.label.toLowerCase().includes(normalizedQuery) ||
        f.description.toLowerCase().includes(normalizedQuery) ||
        'mono'.includes(normalizedQuery) ||
        'code'.includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const filteredSerif = useMemo(() => {
    if (!normalizedQuery) return SERIF_EDITOR_FONTS;
    return SERIF_EDITOR_FONTS.filter(
      f =>
        f.label.toLowerCase().includes(normalizedQuery) ||
        f.description.toLowerCase().includes(normalizedQuery) ||
        'serif'.includes(normalizedQuery) ||
        'book'.includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const revertPreview = () => {
    setHoveredFontId(null);
    applyEditorTypography(latestSavedFontIdRef.current);
  };

  const closeAndRevert = () => {
    setIsOpen(false);
    setQuery('');
    revertPreview();
  };

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        closeAndRevert();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeAndRevert();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown, true);
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen]);

  // Cleanup hover preview on unmount
  useEffect(() => {
    return () => {
      applyEditorTypography(latestSavedFontIdRef.current);
    };
  }, []);

  const handleHoverFont = (fontId: EditorFontFamily) => {
    setHoveredFontId(fontId);
    applyEditorTypography(fontId);
  };

  const handleCommitFont = (fontId: EditorFontFamily) => {
    latestSavedFontIdRef.current = fontId;
    setHoveredFontId(null);
    setIsOpen(false);
    setQuery('');
    applyEditorTypography(fontId);
    onChange(fontId);
  };

  const renderGroup = (title: string, items: EditorFontDefinition[]) => {
    if (items.length === 0) return null;
    return (
      <div key={title} className="space-y-0.5">
        <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500 flex items-center justify-between">
          <span>{title}</span>
          <span className="tabular-nums">{items.length}</span>
        </div>
        {items.map(font => {
          const isActive = savedFont.id === font.id;
          const isPreviewing = hoveredFontId === font.id;
          return (
            <button
              key={font.id}
              type="button"
              role="option"
              aria-selected={isActive}
              onMouseEnter={() => handleHoverFont(font.id)}
              onFocus={() => handleHoverFont(font.id)}
              onClick={() => handleCommitFont(font.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition ${
                isPreviewing || isActive
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-300 hover:bg-zinc-800/80 hover:text-white'
              }`}
            >
              <div className="flex flex-col min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-xs font-medium truncate ${
                      isActive ? 'text-cyan-400' : ''
                    }`}
                    style={{ fontFamily: font.fontFamilyStack }}
                  >
                    {font.label}
                  </span>
                </div>
                <span className="text-[10px] text-zinc-500 truncate">{font.description}</span>
              </div>
              {isActive && (
                <Check size={14} className="text-cyan-400 shrink-0" aria-label="Active font" />
              )}
            </button>
          );
        })}
      </div>
    );
  };

  const activeDisplayFont = hoveredFont || savedFont;

  return (
    <div ref={containerRef} className="relative">
      {/* Active Font Menu Bar Trigger */}
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => {
          if (isOpen) {
            closeAndRevert();
          } else {
            setIsOpen(true);
          }
        }}
        className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border text-left transition ${
          isOpen
            ? 'border-cyan-500/70 bg-zinc-900 ring-1 ring-cyan-500/30'
            : 'border-zinc-800 bg-zinc-900/90 hover:border-zinc-700'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span
            className="text-xs font-medium text-white truncate px-2 py-0.5 rounded bg-zinc-800/80 border border-zinc-700/60"
            style={{ fontFamily: activeDisplayFont.fontFamilyStack }}
          >
            {activeDisplayFont.label}
          </span>
          <span className="text-xs text-zinc-500 whitespace-nowrap shrink-0 capitalize">
            · {activeDisplayFont.category}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hoveredFont && hoveredFont.id !== savedFont.id ? (
            <span className="text-[11px] text-cyan-400 whitespace-nowrap">
              Previewing {hoveredFont.label}
            </span>
          ) : null}
          <ChevronDown
            size={15}
            className={`text-zinc-400 transition-transform duration-150 ${
              isOpen ? 'rotate-180 text-cyan-400' : ''
            }`}
          />
        </div>
      </button>

      {/* Dropdown Menu */}
      {isOpen && (
        <div
          role="listbox"
          aria-label="Editor fonts"
          className="absolute left-0 right-0 top-full mt-1.5 z-50 rounded-xl border border-zinc-700/90 bg-zinc-900 shadow-2xl overflow-hidden"
        >
          {/* Search Bar */}
          <div className="p-2 border-b border-zinc-800 flex items-center gap-2 bg-zinc-950/60">
            <Search size={13} className="text-zinc-500 shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search fonts (e.g., Inter, JetBrains, Merriweather)..."
              className="flex-1 bg-transparent text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
                className="p-0.5 text-zinc-400 hover:text-white rounded"
                aria-label="Clear font search"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* Font Categories */}
          <div
            onMouseLeave={revertPreview}
            className="max-h-72 overflow-y-auto p-1.5 space-y-2.5"
          >
            {filteredSans.length === 0 &&
            filteredMono.length === 0 &&
            filteredSerif.length === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-zinc-500">
                No fonts match &ldquo;{query}&rdquo;
              </div>
            ) : (
              <>
                {renderGroup('Sans-Serif (Clean UI & Study)', filteredSans)}
                {renderGroup('Monospace (Technical & Markdown Precision)', filteredMono)}
                {renderGroup('Serif (Long-Form & Book-Style Reading)', filteredSerif)}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
