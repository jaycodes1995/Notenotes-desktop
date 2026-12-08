import { SyncConfig } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { resolveProfileRemoteBasePath } from '../../profileManager';
import { isTrashedRemotePath, isTrashedRemotePayload } from '../syncManager';

function encodeWebDavSegments(relPath: string): string {
  return relPath
    .replace(/\\/g, '/')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => encodeURIComponent(s))
    .join('/');
}

function buildWebDavProfileBaseUrl(config: SyncConfig): string {
  const rootUrl = (config.webdavUrl || '').trim().replace(/\/+$/, '');
  const basePath = resolveProfileRemoteBasePath(config);
  return `${rootUrl}/${encodeWebDavSegments(basePath)}`;
}

async function ensureWebDavCollections(
  config: SyncConfig,
  relativeDirSegments: string[],
  authHeader: string
): Promise<void> {
  const rootUrl = (config.webdavUrl || '').trim().replace(/\/+$/, '');
  if (!rootUrl) return;
  let current = rootUrl;
  for (const seg of relativeDirSegments) {
    if (!seg) continue;
    current = `${current}/${encodeURIComponent(seg)}`;
    try {
      await fetch(current, {
        method: 'MKCOL',
        headers: { Authorization: authHeader },
      });
    } catch {
      // Collection may already exist
    }
  }
}

export const webdavAdapter: SyncTargetAdapter = {
  name: 'WebDAV / Nextcloud',
  async testConnection(config: SyncConfig): Promise<boolean> {
    if (!config.webdavUrl) return false;
    try {
      const auth = btoa(`${config.webdavUser || ''}:${config.webdavPass || ''}`);
      const res = await fetch(config.webdavUrl, {
        method: 'PROPFIND',
        headers: {
          Authorization: `Basic ${auth}`,
          Depth: '1',
        },
      });
      return res.ok || res.status === 207;
    } catch {
      return false;
    }
  },
  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    if (!config.webdavUrl) return [];
    try {
      const auth = btoa(`${config.webdavUser || ''}:${config.webdavPass || ''}`);
      const profileBaseUrl = buildWebDavProfileBaseUrl(config);
      const res = await fetch(profileBaseUrl, {
        method: 'PROPFIND',
        headers: { Authorization: `Basic ${auth}`, Depth: 'infinity' },
      });
      if (!res.ok && res.status !== 207) return [];
      const text = await res.text();
      const files: RemoteFile[] = [];
      const basePath = resolveProfileRemoteBasePath(config);
      const encodedBase = encodeWebDavSegments(basePath);
      const matches = text.matchAll(/<d:href>([^<]+)<\/d:href>/gi);
      for (const match of matches) {
        const href = decodeURIComponent(match[1]);
        const lowerHref = href.toLowerCase();
        if (
          lowerHref.endsWith('.md') ||
          lowerHref.endsWith('.enc') ||
          lowerHref.endsWith('/manifest.json')
        ) {
          const marker = `/${basePath}/`;
          const altMarker = `/${encodedBase}/`;
          let rel = href.split('/').pop() || href;
          const idx = href.indexOf(marker);
          const altIdx = href.indexOf(altMarker);
          if (idx >= 0) rel = href.slice(idx + marker.length);
          else if (altIdx >= 0) rel = href.slice(altIdx + altMarker.length);
          const cleanRel = rel.replace(/^\/+/, '');
          if (!isTrashedRemotePath(cleanRel)) {
            files.push({ path: cleanRel, content: '', updatedAt: Date.now() });
          }
        }
      }
      return files;
    } catch {
      return [];
    }
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!config.webdavUrl || isTrashedRemotePayload(file)) return;
    const auth = `Basic ${btoa(`${config.webdavUser || ''}:${config.webdavPass || ''}`)}`;
    const basePath = resolveProfileRemoteBasePath(config);
    const cleanRel = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = cleanRel.split('/').filter(Boolean);
    const fileName = parts.pop() || cleanRel;
    await ensureWebDavCollections(
      config,
      [...basePath.split('/').filter(Boolean), ...parts],
      auth
    );
    const url = `${buildWebDavProfileBaseUrl(config)}/${encodeWebDavSegments(
      [...parts, fileName].join('/')
    )}`;
    const contentType = fileName.toLowerCase().endsWith('.json')
      ? 'application/json'
      : 'text/markdown';
    await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: auth,
        'Content-Type': contentType,
      },
      body: file.content,
    });
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    if (!config.webdavUrl) return;
    const auth = `Basic ${btoa(`${config.webdavUser || ''}:${config.webdavPass || ''}`)}`;
    const url = `${buildWebDavProfileBaseUrl(config)}/${encodeWebDavSegments(path)}`;
    await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: auth },
    });
  },
};
