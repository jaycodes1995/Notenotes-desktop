import {
  CommunityRegistryPlugin,
  InstalledPluginRecord,
  PluginManifest,
} from '../../types/plugin';
import { normalizePluginManifest, pluginManager } from './pluginManager';

export const CURATED_COMMUNITY_REGISTRY_URL =
  'https://raw.githubusercontent.com/jaycodes1995/Notenotes-desktop/community/community-plugins.json';

export const GITHUB_TOPIC_SEARCH_URL =
  'https://api.github.com/search/repositories?q=topic:notenotes-plugin&sort=stars&order=desc&per_page=40';

const REGISTRY_CACHE_STORAGE_KEY = 'notenotes_community_registry_cache_v1';
const REGISTRY_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_REMOTE_FILE_BYTES = 1024 * 1024; // 1 MB
const FETCH_TIMEOUT_MS = 9000;

const ALLOWED_GITHUB_HOSTS = new Set([
  'raw.githubusercontent.com',
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
]);

interface RegistryCachePayload {
  fetchedAt: number;
  entries: CommunityRegistryPlugin[];
}

export interface FetchRegistryResult {
  entries: CommunityRegistryPlugin[];
  fetchedAt: number;
  fromCache: boolean;
  warning?: string;
}

function isAllowedGitHubUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isSafeRepoRelativeFile(relPath: unknown): relPath is string {
  if (typeof relPath !== 'string') return false;
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\\')) {
    return false;
  }
  return true;
}

async function fetchTextBounded(
  url: string,
  acceptJson = false,
  allowNotFound = false
): Promise<string | null> {
  if (!isAllowedGitHubUrl(url)) {
    throw new Error('Blocked non-GitHub plugin registry URL.');
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: acceptJson
        ? { Accept: 'application/vnd.github+json' }
        : { Accept: 'text/plain, application/json, */*' },
    });
    if (res.status === 404 && allowNotFound) {
      return null;
    }
    if (!res.ok) {
      if (allowNotFound) return null;
      throw new Error(`HTTP ${res.status}`);
    }
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MAX_REMOTE_FILE_BYTES) {
      throw new Error('Remote plugin file exceeds 1 MB size limit.');
    }
    const text = await res.text();
    if (text.length > MAX_REMOTE_FILE_BYTES) {
      throw new Error('Remote plugin file exceeds 1 MB size limit.');
    }
    return text;
  } finally {
    window.clearTimeout(timer);
  }
}

function readCachedRegistry(): RegistryCachePayload | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(REGISTRY_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RegistryCachePayload>;
    if (
      typeof parsed.fetchedAt !== 'number' ||
      !Array.isArray(parsed.entries)
    ) {
      return null;
    }
    return {
      fetchedAt: parsed.fetchedAt,
      entries: parsed.entries,
    };
  } catch {
    return null;
  }
}

function writeCachedRegistry(payload: RegistryCachePayload): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(REGISTRY_CACHE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function compareSemver(remoteVersion: string, localVersion: string): number {
  const parse = (v: string) =>
    String(v || '0.0.0')
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map(part => {
        const n = parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const a = parse(remoteVersion);
  const b = parse(localVersion);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

export function hasPluginUpdate(
  installed: InstalledPluginRecord,
  registryEntries: CommunityRegistryPlugin[]
): CommunityRegistryPlugin | null {
  const match = registryEntries.find(
    e =>
      e.id === installed.id ||
      (installed.registryRepo &&
        e.repoFullName &&
        e.repoFullName.toLowerCase() === installed.registryRepo.toLowerCase())
  );
  if (!match) return null;
  return compareSemver(match.version, installed.manifest.version) > 0 ? match : null;
}

function buildRawUrl(repoFullName: string, branch: string, filePath: string): string {
  const cleanRel = filePath.replace(/^\.\//, '');
  return `https://raw.githubusercontent.com/${repoFullName}/${encodeURIComponent(branch)}/${cleanRel}`;
}

function inferCategory(rawCategory: unknown, topics?: unknown): string {
  if (typeof rawCategory === 'string' && rawCategory.trim()) {
    return rawCategory.trim();
  }
  if (Array.isArray(topics)) {
    const topicSet = topics.map(t => String(t).toLowerCase());
    if (topicSet.some(t => t.includes('theme') || t.includes('css'))) return 'Themes';
    if (topicSet.some(t => t.includes('export') || t.includes('sync'))) return 'Export';
    if (topicSet.some(t => t.includes('editor') || t.includes('markdown'))) return 'Editor';
    if (topicSet.some(t => t.includes('task') || t.includes('productivity'))) return 'Productivity';
  }
  return 'Productivity';
}

async function fetchCuratedRegistry(): Promise<CommunityRegistryPlugin[]> {
  try {
    const raw = await fetchTextBounded(CURATED_COMMUNITY_REGISTRY_URL, false, true);
    if (!raw || !raw.trim()) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { plugins?: unknown }).plugins)
      ? (parsed as { plugins: unknown[] }).plugins
      : [];

    const results: CommunityRegistryPlugin[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const repoFullName = typeof obj.repo === 'string' ? obj.repo.trim() : undefined;
      const defaultBranch =
        typeof obj.branch === 'string' && obj.branch.trim() ? obj.branch.trim() : 'main';
      const fallbackId = repoFullName?.split('/').pop() || 'community-plugin';
      const manifest = normalizePluginManifest(
        obj as Partial<PluginManifest>,
        fallbackId
      );

      results.push({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description,
        minAppVersion: manifest.minAppVersion,
        category: inferCategory(obj.category),
        repoFullName,
        defaultBranch,
        htmlUrl:
          typeof obj.htmlUrl === 'string' && isAllowedGitHubUrl(obj.htmlUrl)
            ? obj.htmlUrl
            : repoFullName
            ? `https://github.com/${repoFullName}`
            : undefined,
        stars: typeof obj.stars === 'number' && Number.isFinite(obj.stars) ? obj.stars : 0,
        source: 'curated',
        manifestUrl:
          typeof obj.manifestUrl === 'string' && isAllowedGitHubUrl(obj.manifestUrl)
            ? obj.manifestUrl
            : repoFullName
            ? buildRawUrl(repoFullName, defaultBranch, 'manifest.json')
            : undefined,
        mainUrl:
          typeof obj.mainUrl === 'string' && isAllowedGitHubUrl(obj.mainUrl)
            ? obj.mainUrl
            : repoFullName
            ? buildRawUrl(
                repoFullName,
                defaultBranch,
                isSafeRepoRelativeFile(obj.main) ? obj.main : 'main.js'
              )
            : undefined,
        cssUrl:
          typeof obj.cssUrl === 'string' && isAllowedGitHubUrl(obj.cssUrl)
            ? obj.cssUrl
            : repoFullName
            ? buildRawUrl(
                repoFullName,
                defaultBranch,
                isSafeRepoRelativeFile(obj.css) ? obj.css : 'styles.css'
              )
            : undefined,
        mainFile: isSafeRepoRelativeFile(obj.main) ? obj.main : 'main.js',
        cssFile: isSafeRepoRelativeFile(obj.css) ? obj.css : 'styles.css',
      });
    }
    return results;
  } catch {
    // Gracefully ignored if branch/file does not exist yet
    return [];
  }
}

interface GitHubRepoSearchItem {
  full_name?: string;
  name?: string;
  description?: string;
  html_url?: string;
  default_branch?: string;
  stargazers_count?: number;
  topics?: string[];
  owner?: { login?: string };
}

async function fetchGitHubTopicPlugins(): Promise<{
  entries: CommunityRegistryPlugin[];
  warning?: string;
}> {
  try {
    const raw = await fetchTextBounded(GITHUB_TOPIC_SEARCH_URL, true);
    if (!raw) return { entries: [] };
    const parsed = JSON.parse(raw) as { items?: GitHubRepoSearchItem[] };
    const repos = Array.isArray(parsed.items) ? parsed.items : [];

    // Resolve each repo's root manifest.json in bounded batches of 6
    const entries: CommunityRegistryPlugin[] = [];
    const batchSize = 6;
    for (let i = 0; i < repos.length; i += batchSize) {
      const slice = repos.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        slice.map(async (repo): Promise<CommunityRegistryPlugin | null> => {
          const fullName = repo.full_name?.trim();
          const branch = repo.default_branch?.trim() || 'main';
          if (!fullName || !/^[^/]+\/[^/]+$/.test(fullName)) return null;

          const manifestUrl = buildRawUrl(fullName, branch, 'manifest.json');
          try {
            const manifestRaw = await fetchTextBounded(manifestUrl, false, true);
            if (!manifestRaw) return null;
            const manifestParsed = JSON.parse(manifestRaw) as Partial<PluginManifest>;
            if (!manifestParsed || typeof manifestParsed !== 'object') return null;

            const manifest = normalizePluginManifest(
              {
                ...manifestParsed,
                author: manifestParsed.author || repo.owner?.login || 'Community',
                description:
                  manifestParsed.description ||
                  repo.description ||
                  'Community plugin discovered via GitHub.',
              },
              repo.name || 'notenotes-plugin'
            );

            const mainFile = isSafeRepoRelativeFile(manifestParsed.main)
              ? manifestParsed.main.trim()
              : 'main.js';
            const cssFile =
              isSafeRepoRelativeFile(manifestParsed.css) &&
              manifestParsed.css.trim().toLowerCase().endsWith('.css')
                ? manifestParsed.css.trim()
                : 'styles.css';

            return {
              id: manifest.id,
              name: manifest.name,
              version: manifest.version,
              author: manifest.author,
              description: manifest.description,
              minAppVersion: manifest.minAppVersion,
              category: inferCategory(manifestParsed.category, repo.topics),
              repoFullName: fullName,
              defaultBranch: branch,
              htmlUrl:
                repo.html_url && isAllowedGitHubUrl(repo.html_url)
                  ? repo.html_url
                  : `https://github.com/${fullName}`,
              stars:
                typeof repo.stargazers_count === 'number' ? repo.stargazers_count : 0,
              source: 'github-topic',
              manifestUrl,
              mainUrl: buildRawUrl(fullName, branch, mainFile),
              cssUrl: buildRawUrl(fullName, branch, cssFile),
              mainFile,
              cssFile,
            };
          } catch {
            // Repo doesn't have a readable root manifest.json yet
            return null;
          }
        })
      );

      for (const item of batchResults) {
        if (item) entries.push(item);
      }
    }

    return { entries };
  } catch (err) {
    return {
      entries: [],
      warning:
        err instanceof Error
          ? `Could not reach GitHub topic search (${err.message}).`
          : 'Could not reach GitHub topic search.',
    };
  }
}

export async function fetchCommunityRegistry(options?: {
  forceRefresh?: boolean;
}): Promise<FetchRegistryResult> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const cached = readCachedRegistry();
  const now = Date.now();

  if (!forceRefresh && cached && now - cached.fetchedAt < REGISTRY_CACHE_TTL_MS) {
    return {
      entries: cached.entries,
      fetchedAt: cached.fetchedAt,
      fromCache: true,
    };
  }

  const [curated, topicRes] = await Promise.all([
    fetchCuratedRegistry(),
    fetchGitHubTopicPlugins(),
  ]);

  const byId = new Map<string, CommunityRegistryPlugin>();
  for (const entry of topicRes.entries) {
    byId.set(entry.id, entry);
  }
  for (const entry of curated) {
    const existing = byId.get(entry.id);
    if (existing) {
      byId.set(entry.id, {
        ...existing,
        ...entry,
        stars: Math.max(entry.stars, existing.stars),
      });
    } else {
      byId.set(entry.id, entry);
    }
  }

  const merged = Array.from(byId.values()).sort(
    (a, b) => b.stars - a.stars || a.name.localeCompare(b.name)
  );

  // If network failed but stale cache exists, keep stale cache with warning
  if (merged.length === 0 && topicRes.warning && cached) {
    return {
      entries: cached.entries,
      fetchedAt: cached.fetchedAt,
      fromCache: true,
      warning: topicRes.warning,
    };
  }

  const payload: RegistryCachePayload = {
    fetchedAt: now,
    entries: merged,
  };
  writeCachedRegistry(payload);

  return {
    entries: merged,
    fetchedAt: now,
    fromCache: false,
    warning: topicRes.warning,
  };
}

interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

async function fetchLatestReleaseAssets(
  repoFullName: string
): Promise<Map<string, string>> {
  const assetMap = new Map<string, string>();
  try {
    const url = `https://api.github.com/repos/${repoFullName}/releases/latest`;
    const raw = await fetchTextBounded(url, true, true);
    if (!raw) return assetMap;
    const parsed = JSON.parse(raw) as { assets?: GitHubReleaseAsset[] };
    const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
    for (const asset of assets) {
      if (
        typeof asset.name === 'string' &&
        typeof asset.browser_download_url === 'string' &&
        isAllowedGitHubUrl(asset.browser_download_url)
      ) {
        assetMap.set(asset.name.toLowerCase(), asset.browser_download_url);
      }
    }
  } catch {
    // No release assets or repo release unavailable
  }
  return assetMap;
}

export async function installOrUpdateRegistryPlugin(
  entry: CommunityRegistryPlugin
): Promise<InstalledPluginRecord> {
  const branch = entry.defaultBranch || 'main';
  let releaseAssets: Map<string, string> | null = null;
  const getReleaseAssets = async () => {
    if (!releaseAssets && entry.repoFullName) {
      releaseAssets = await fetchLatestReleaseAssets(entry.repoFullName);
    }
    return releaseAssets || new Map<string, string>();
  };

  let manifestObj: Partial<PluginManifest> = {
    id: entry.id,
    name: entry.name,
    version: entry.version,
    author: entry.author,
    description: entry.description,
    minAppVersion: entry.minAppVersion,
    category: entry.category,
  };

  if (entry.manifestUrl) {
    try {
      const mRaw = await fetchTextBounded(entry.manifestUrl, false, true);
      if (mRaw) {
        manifestObj = { ...manifestObj, ...(JSON.parse(mRaw) as Partial<PluginManifest>) };
      } else {
        const assets = await getReleaseAssets();
        const assetManifestUrl = assets.get('manifest.json');
        if (assetManifestUrl) {
          const assetRaw = await fetchTextBounded(assetManifestUrl, false, true);
          if (assetRaw) {
            manifestObj = { ...manifestObj, ...(JSON.parse(assetRaw) as Partial<PluginManifest>) };
          }
        }
      }
    } catch {
      const assets = await getReleaseAssets();
      const assetManifestUrl = assets.get('manifest.json');
      if (assetManifestUrl) {
        const mRaw = await fetchTextBounded(assetManifestUrl, false, true);
        if (mRaw) {
          manifestObj = { ...manifestObj, ...(JSON.parse(mRaw) as Partial<PluginManifest>) };
        }
      }
    }
  }

  const normalizedManifest = normalizePluginManifest(manifestObj, entry.id);
  const mainFile = isSafeRepoRelativeFile(normalizedManifest.main)
    ? normalizedManifest.main.trim()
    : entry.mainFile || 'main.js';
  const cssFile =
    isSafeRepoRelativeFile(normalizedManifest.css) &&
    normalizedManifest.css.trim().toLowerCase().endsWith('.css')
      ? normalizedManifest.css.trim()
      : entry.cssFile || 'styles.css';

  let code: string | undefined;
  const candidateMainUrl =
    entry.mainUrl ||
    (entry.repoFullName ? buildRawUrl(entry.repoFullName, branch, mainFile) : undefined);

  if (candidateMainUrl) {
    try {
      const fetched = await fetchTextBounded(candidateMainUrl, false, true);
      if (fetched !== null) {
        code = fetched;
      } else {
        const assets = await getReleaseAssets();
        const assetMainUrl = assets.get(mainFile.toLowerCase()) || assets.get('main.js');
        if (assetMainUrl) {
          code = (await fetchTextBounded(assetMainUrl, false, true)) ?? undefined;
        }
      }
    } catch {
      const assets = await getReleaseAssets();
      const assetMainUrl = assets.get(mainFile.toLowerCase()) || assets.get('main.js');
      if (assetMainUrl) {
        code = (await fetchTextBounded(assetMainUrl, false, true)) ?? undefined;
      }
    }
  }

  let css: string | undefined;
  const candidateCssUrl =
    entry.cssUrl ||
    (entry.repoFullName ? buildRawUrl(entry.repoFullName, branch, cssFile) : undefined);
  if (candidateCssUrl) {
    try {
      const fetchedCss = await fetchTextBounded(candidateCssUrl, false, true);
      if (fetchedCss !== null) {
        css = fetchedCss;
      } else {
        const assets = await getReleaseAssets();
        const assetCssUrl = assets.get(cssFile.toLowerCase()) || assets.get('styles.css');
        if (assetCssUrl) {
          css = (await fetchTextBounded(assetCssUrl, false, true)) ?? undefined;
        }
      }
    } catch {
      const assets = await getReleaseAssets();
      const assetCssUrl = assets.get(cssFile.toLowerCase()) || assets.get('styles.css');
      if (assetCssUrl) {
        css = (await fetchTextBounded(assetCssUrl, false, true)) ?? undefined;
      }
    }
  }

  if (!code && !css) {
    throw new Error(
      `Could not download main.js or styles.css from ${entry.repoFullName || entry.name}.`
    );
  }

  return pluginManager.upsertInstalledPlugin({
    id: normalizedManifest.id,
    manifest: normalizedManifest,
    code,
    css,
    source: 'github-registry',
    registryRepo: entry.repoFullName,
    enabled: true,
  });
}
