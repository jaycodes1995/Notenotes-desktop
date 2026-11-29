export interface LocalImageCandidate {
  key: string;
  normalizedPath: string;
  folderPath: string;
  name: string;
}

const MD_IMAGE_REF_RE = /!\[([^\]]*)\]\(([^)\n]+)\)/g;
const HTML_IMG_SRC_RE = /(<img\b[^>]*\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*>)/gi;
const WIKI_IMAGE_EMBED_RE = /!\[\[([^\]|\n]+)(?:\|([^\]]*))?\]\]/g;

function safeDecodeURIComponent(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function stripMarkdownLinkTarget(rawTarget: string): { path: string; titleSuffix: string } {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>');
    if (closeIdx > 1) {
      return {
        path: trimmed.slice(1, closeIdx).trim(),
        titleSuffix: trimmed.slice(closeIdx + 1),
      };
    }
  }
  const titleMatch = trimmed.match(/^(\S+)(\s+["'(].*)$/);
  if (titleMatch) {
    return { path: titleMatch[1], titleSuffix: titleMatch[2] };
  }
  return { path: trimmed, titleSuffix: '' };
}

export function isExternalOrEmbeddedImageRef(ref: string): boolean {
  const lower = ref.trim().toLowerCase();
  return (
    !lower ||
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('notenotes-img://') ||
    lower.startsWith('#')
  );
}

export function resolveRelativeAssetPath(baseFolder: string, rawRef: string): string {
  const withoutHashQuery = rawRef.split(/[?#]/)[0].trim();
  const decoded = safeDecodeURIComponent(withoutHashQuery).replace(/\\/g, '/');
  const baseParts = decoded.startsWith('/')
    ? []
    : baseFolder
        .replace(/\\/g, '/')
        .split('/')
        .map(s => s.trim())
        .filter(Boolean);

  const refParts = decoded
    .replace(/^\/+/, '')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean);

  const stack = [...baseParts];
  for (const part of refParts) {
    if (part === '.') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/').toLowerCase();
}

export function createLocalImageResolver(images: LocalImageCandidate[], rootFolder = '') {
  const byFullPath = new Map<string, LocalImageCandidate>();
  const byFileName = new Map<string, LocalImageCandidate[]>();

  for (const img of images) {
    const fullKey = img.normalizedPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (!byFullPath.has(fullKey)) {
      byFullPath.set(fullKey, img);
    }
    const lowerName = img.name.trim().toLowerCase();
    const list = byFileName.get(lowerName);
    if (list) list.push(img);
    else byFileName.set(lowerName, [img]);
  }

  const resolve = (noteFolder: string, rawRef: string): LocalImageCandidate | null => {
    if (isExternalOrEmbeddedImageRef(rawRef)) return null;
    const withoutHashQuery = rawRef.split(/[?#]/)[0].trim();
    const decoded = safeDecodeURIComponent(withoutHashQuery).replace(/\\/g, '/').trim();
    if (!decoded) return null;

    // 1. Exact path relative to the note's directory inside the zip/folder
    const relativeToNote = resolveRelativeAssetPath(noteFolder, decoded);
    if (byFullPath.has(relativeToNote)) {
      return byFullPath.get(relativeToNote)!;
    }

    // 2. Path relative to archive/root folder (e.g. :/id or /_resources/img.png or _resources/img.png)
    const rootRef = decoded.replace(/^:?\//, '');
    const relativeToRoot = resolveRelativeAssetPath(rootFolder, rootRef);
    if (byFullPath.has(relativeToRoot)) {
      return byFullPath.get(relativeToRoot)!;
    }
    if (byFullPath.has(rootRef.toLowerCase())) {
      return byFullPath.get(rootRef.toLowerCase())!;
    }

    // 3. Suffix match on normalized relative path (e.g. _resources/foo.png or attachments/foo.png)
    const cleanSuffix = decoded.replace(/^(?:\.?\/)+/, '').toLowerCase();
    if (cleanSuffix.includes('/')) {
      const suffixNeedle = `/${cleanSuffix}`;
      const notePrefix = noteFolder ? `${noteFolder.toLowerCase()}/` : '';
      let bestMatch: LocalImageCandidate | null = null;
      for (const [fullKey, img] of byFullPath.entries()) {
        if (fullKey.endsWith(suffixNeedle) || fullKey === cleanSuffix) {
          if (notePrefix && fullKey.startsWith(notePrefix)) return img;
          if (!bestMatch) bestMatch = img;
        }
      }
      if (bestMatch) return bestMatch;
    }

    // 4. Filename fallback (preferring same folder, then descendant folder, then tree)
    const baseName = (decoded.split('/').pop() || '').trim().toLowerCase();
    if (!baseName) return null;
    const candidates = byFileName.get(baseName);
    if (!candidates || candidates.length === 0) return null;

    const noteLower = noteFolder.toLowerCase();
    const sameFolder = candidates.find(c => c.folderPath.toLowerCase() === noteLower);
    if (sameFolder) return sameFolder;

    if (noteLower) {
      const descendant = candidates.find(c => c.folderPath.toLowerCase().startsWith(`${noteLower}/`));
      if (descendant) return descendant;
    }

    return candidates[0];
  };

  return { resolve };
}

export function collectReferencedLocalImages(
  content: string,
  noteFolder: string,
  resolveImg: (folder: string, ref: string) => LocalImageCandidate | null,
  referencedKeys: Set<string>
): void {
  for (const match of content.matchAll(MD_IMAGE_REF_RE)) {
    const { path } = stripMarkdownLinkTarget(match[2] || '');
    const resolved = resolveImg(noteFolder, path);
    if (resolved) referencedKeys.add(resolved.key);
  }
  for (const match of content.matchAll(HTML_IMG_SRC_RE)) {
    const rawUrl = match[2] ?? match[3] ?? match[4] ?? '';
    const resolved = resolveImg(noteFolder, rawUrl);
    if (resolved) referencedKeys.add(resolved.key);
  }
  for (const match of content.matchAll(WIKI_IMAGE_EMBED_RE)) {
    const rawPath = (match[1] || '').trim();
    const resolved = resolveImg(noteFolder, rawPath);
    if (resolved) referencedKeys.add(resolved.key);
  }
}

export function rewriteLocalImageLinks(
  content: string,
  noteFolder: string,
  resolveImg: (folder: string, ref: string) => LocalImageCandidate | null,
  uriByImageKey: Map<string, string>
): string {
  let next = content.replace(MD_IMAGE_REF_RE, (full, alt, target) => {
    const { path, titleSuffix } = stripMarkdownLinkTarget(target);
    const resolved = resolveImg(noteFolder, path);
    const uri = resolved ? uriByImageKey.get(resolved.key) : undefined;
    if (!uri) return full;
    return `![${alt}](${uri}${titleSuffix})`;
  });

  next = next.replace(HTML_IMG_SRC_RE, (full, prefix, dq, sq, bare, suffix) => {
    const rawUrl = dq ?? sq ?? bare ?? '';
    const resolved = resolveImg(noteFolder, rawUrl);
    const uri = resolved ? uriByImageKey.get(resolved.key) : undefined;
    if (!uri) return full;
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';
    return `${prefix}${quote}${uri}${quote}${suffix}`;
  });

  next = next.replace(WIKI_IMAGE_EMBED_RE, (full, rawTarget, aliasOrWidth) => {
    const resolved = resolveImg(noteFolder, (rawTarget || '').trim());
    const uri = resolved ? uriByImageKey.get(resolved.key) : undefined;
    if (!uri) return full;
    const cleanAlt =
      aliasOrWidth && !/^\d+(?:x\d+)?$/i.test(aliasOrWidth.trim())
        ? aliasOrWidth.trim()
        : resolved!.name;
    return `![${cleanAlt}](${uri})`;
  });

  return next;
}
