import { EditorFontFamily } from '../types/note';

export type FontGroupCategory = 'sans' | 'mono' | 'serif';

export interface EditorFontDefinition {
  id: EditorFontFamily;
  label: string;
  category: FontGroupCategory;
  description: string;
  fontFamilyStack: string;
}

export const EDITOR_FONTS: EditorFontDefinition[] = [
  // Sans-Serif
  {
    id: 'system-sans',
    label: 'System Sans (Default)',
    category: 'sans',
    description: 'Clean native system interface stack',
    fontFamilyStack: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  {
    id: 'inter',
    label: 'Inter',
    category: 'sans',
    description: 'Modern polished grotesque for crisp UI and notes',
    fontFamilyStack: '"Inter", system-ui, -apple-system, sans-serif',
  },
  {
    id: 'plex-sans',
    label: 'IBM Plex Sans',
    category: 'sans',
    description: 'Humanist neo-grotesque engineered for readability',
    fontFamilyStack: '"IBM Plex Sans", system-ui, sans-serif',
  },
  {
    id: 'atkinson',
    label: 'Atkinson Hyperlegible',
    category: 'sans',
    description: 'Distinct character shapes for effortless long reading',
    fontFamilyStack: '"Atkinson Hyperlegible", system-ui, sans-serif',
  },

  // Monospace
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    category: 'mono',
    description: 'Optimized for developer notes and code snippets',
    fontFamilyStack: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
  },
  {
    id: 'fira-code',
    label: 'Fira Code',
    category: 'mono',
    description: 'Monospace with programming ligatures',
    fontFamilyStack: '"Fira Code", ui-monospace, monospace',
  },
  {
    id: 'plex-mono',
    label: 'IBM Plex Mono',
    category: 'mono',
    description: 'Precise technical typewriter aesthetic',
    fontFamilyStack: '"IBM Plex Mono", ui-monospace, monospace',
  },
  {
    id: 'system-mono',
    label: 'Consolas / System Mono',
    category: 'mono',
    description: 'Classic OS-native code font stack',
    fontFamilyStack: 'ui-monospace, "Cascadia Code", Consolas, "Liberation Mono", monospace',
  },

  // Serif
  {
    id: 'merriweather',
    label: 'Merriweather',
    category: 'serif',
    description: 'Warm book-style serif for immersive writing',
    fontFamilyStack: '"Merriweather", Georgia, serif',
  },
  {
    id: 'lora',
    label: 'Lora',
    category: 'serif',
    description: 'Contemporary brushed serif with moderate contrast',
    fontFamilyStack: '"Lora", Georgia, serif',
  },
  {
    id: 'georgia-serif',
    label: 'Georgia Classic',
    category: 'serif',
    description: 'Traditional editorial journal serif',
    fontFamilyStack: 'Georgia, "Times New Roman", serif',
  },
];

export const SANS_EDITOR_FONTS = EDITOR_FONTS.filter(f => f.category === 'sans');
export const MONO_EDITOR_FONTS = EDITOR_FONTS.filter(f => f.category === 'mono');
export const SERIF_EDITOR_FONTS = EDITOR_FONTS.filter(f => f.category === 'serif');

const FONT_MAP = new Map<string, EditorFontDefinition>(
  EDITOR_FONTS.map(f => [f.id, f])
);

export function getEditorFontDefinition(fontId?: string | null): EditorFontDefinition {
  if (fontId && FONT_MAP.has(fontId)) {
    return FONT_MAP.get(fontId)!;
  }
  // Fallback support for legacy 'sans' or 'mono'
  if (fontId === 'mono') {
    return FONT_MAP.get('jetbrains-mono') || EDITOR_FONTS[4];
  }
  return EDITOR_FONTS[0]; // System Sans default
}

export function applyEditorTypography(fontId?: string | null): EditorFontDefinition {
  const font = getEditorFontDefinition(fontId);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.style.setProperty('--editor-font-family', font.fontFamilyStack);
    root.setAttribute('data-editor-font', font.id);
  }
  return font;
}
