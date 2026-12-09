import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { AppThemePreset } from '../types/note';
import {
  DARK_THEME_PRESETS,
  LIGHT_THEME_PRESETS,
  ThemePresetDefinition,
  applyWorkspaceTheme,
  getThemePreset,
} from '../services/themes';

interface ThemeSelectorMenuBarProps {
  value?: AppThemePreset;
  hasCustomCss?: boolean;
  onChange: (themeId: AppThemePreset) => void;
}

const SwatchDots: React.FC<{ theme: ThemePresetDefinition; size?: 'sm' | 'md' }> = ({
  theme,
  size = 'md',
}) => {
  const dim = size === 'sm' ? 'w-2.5 h-2.5' : 'w-3 h-3';
  const ringStyle = { boxShadow: 'inset 0 0 0 1px rgba(128, 128, 128, 0.42)' };
  return (
    <span className="inline-flex items-center gap-1 shrink-0" aria-hidden="true">
      <span
        className={`${dim} rounded-full`}
        style={{ backgroundColor: theme.bgPrimary, ...ringStyle }}
      />
      <span
        className={`${dim} rounded-full`}
        style={{ backgroundColor: theme.bgSecondary, ...ringStyle }}
      />
      <span
        className={`${dim} rounded-full`}
        style={{ backgroundColor: theme.accent, ...ringStyle }}
      />
    </span>
  );
};

export const ThemeSelectorMenuBar: React.FC<ThemeSelectorMenuBarProps> = ({
  value = 'dark',
  hasCustomCss = false,
  onChange,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hoveredThemeId, setHoveredThemeId] = useState<AppThemePreset | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const savedTheme = useMemo(() => getThemePreset(value), [value]);
  const latestSavedThemeIdRef = useRef<AppThemePreset>(savedTheme.id);
  latestSavedThemeIdRef.current = savedTheme.id;

  const hoveredTheme = useMemo(
    () => (hoveredThemeId ? getThemePreset(hoveredThemeId) : null),
    [hoveredThemeId]
  );

  const normalizedQuery = query.trim().toLowerCase();

  const filteredDark = useMemo(() => {
    if (!normalizedQuery) return DARK_THEME_PRESETS;
    return DARK_THEME_PRESETS.filter(
      t =>
        t.label.toLowerCase().includes(normalizedQuery) ||
        t.id.toLowerCase().includes(normalizedQuery) ||
        'dark'.includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const filteredLight = useMemo(() => {
    if (!normalizedQuery) return LIGHT_THEME_PRESETS;
    return LIGHT_THEME_PRESETS.filter(
      t =>
        t.label.toLowerCase().includes(normalizedQuery) ||
        t.id.toLowerCase().includes(normalizedQuery) ||
        'light paper'.includes(normalizedQuery)
    );
  }, [normalizedQuery]);

  const revertPreview = () => {
    setHoveredThemeId(null);
    applyWorkspaceTheme(latestSavedThemeIdRef.current);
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

  // Ensure any uncommitted hover preview is cleanly reverted if the modal or tab unmounts
  useEffect(() => {
    return () => {
      applyWorkspaceTheme(latestSavedThemeIdRef.current);
    };
  }, []);

  const handleHoverTheme = (themeId: AppThemePreset) => {
    setHoveredThemeId(themeId);
    applyWorkspaceTheme(themeId);
  };

  const handleCommitTheme = (themeId: AppThemePreset) => {
    latestSavedThemeIdRef.current = themeId;
    setHoveredThemeId(null);
    setIsOpen(false);
    setQuery('');
    applyWorkspaceTheme(themeId);
    onChange(themeId);
  };

  const renderGroup = (title: string, items: ThemePresetDefinition[]) => {
    if (items.length === 0) return null;
    return (
      <div key={title} className="space-y-0.5">
        <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500 flex items-center justify-between">
          <span>{title}</span>
          <span className="tabular-nums">{items.length}</span>
        </div>
        {items.map(theme => {
          const isActive = savedTheme.id === theme.id;
          const isPreviewing = hoveredThemeId === theme.id;
          return (
            <button
              key={theme.id}
              type="button"
              role="option"
              aria-selected={isActive}
              onMouseEnter={() => handleHoverTheme(theme.id)}
              onFocus={() => handleHoverTheme(theme.id)}
              onClick={() => handleCommitTheme(theme.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition ${
                isPreviewing || isActive
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-300 hover:bg-zinc-800/80 hover:text-white'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <SwatchDots theme={theme} size="sm" />
                <span
                  className={`text-xs font-medium truncate ${
                    isActive ? 'text-cyan-400' : ''
                  }`}
                >
                  {theme.label}
                </span>
              </div>
              {isActive && (
                <Check size={14} className="text-cyan-400 shrink-0" aria-label="Active theme" />
              )}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div ref={containerRef} className="relative">
      {/* Compact Active Theme Menu Bar */}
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
          <SwatchDots theme={hoveredTheme || savedTheme} size="md" />
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-xs font-medium text-white truncate">
              {savedTheme.label}
            </span>
            <span className="text-xs text-zinc-500 whitespace-nowrap shrink-0">
              · {savedTheme.group === 'light' ? 'Light & Paper' : 'Dark'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hoveredTheme && hoveredTheme.id !== savedTheme.id ? (
            <span className="text-[11px] text-cyan-400 whitespace-nowrap">
              Previewing {hoveredTheme.label}
            </span>
          ) : hasCustomCss ? (
            <span className="text-[11px] text-zinc-500 whitespace-nowrap">
              Custom CSS active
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

      {/* Grouped Scrollable Dropdown with Live Hover Preview */}
      {isOpen && (
        <div
          role="listbox"
          aria-label="Theme presets"
          className="absolute left-0 right-0 top-full mt-1.5 z-50 rounded-xl border border-zinc-700/90 bg-zinc-900 shadow-2xl overflow-hidden"
        >
          {/* Compact Search Bar */}
          <div className="p-2 border-b border-zinc-800 flex items-center gap-2 bg-zinc-950/60">
            <Search size={13} className="text-zinc-500 shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search 12 themes (e.g., Nord, Mocha, Sepia, Latte)..."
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
                aria-label="Clear theme search"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* Scrollable Theme Groups */}
          <div
            onMouseLeave={revertPreview}
            className="max-h-72 overflow-y-auto p-1.5 space-y-2.5"
          >
            {filteredDark.length === 0 && filteredLight.length === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-zinc-500">
                No themes match &ldquo;{query}&rdquo;
              </div>
            ) : (
              <>
                {renderGroup('Dark Themes', filteredDark)}
                {renderGroup('Light & Paper Themes', filteredLight)}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
