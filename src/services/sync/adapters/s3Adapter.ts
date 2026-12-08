import { SyncConfig } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { resolveProfileRemoteBasePath } from '../../profileManager';
import { isTrashedRemotePath, isTrashedRemotePayload } from '../syncManager';

function buildS3ObjectKey(config: SyncConfig, relPath: string): string {
  const basePath = resolveProfileRemoteBasePath(config).replace(/^\/+|\/+$/g, '');
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return cleanRel ? `${basePath}/${cleanRel}` : basePath;
}

function buildS3ObjectUrl(config: SyncConfig, objectKey: string): string {
  const endpoint = (config.s3Endpoint || '').trim().replace(/\/+$/, '');
  const bucket = (config.s3Bucket || '').trim().replace(/^\/+|\/+$/g, '');
  const encodedKey = objectKey
    .split('/')
    .map(s => encodeURIComponent(s))
    .join('/');
  return `${endpoint}/${bucket}/${encodedKey}`;
}

export const s3Adapter: SyncTargetAdapter = {
  name: 'S3 / R2 / B2',
  async testConnection(config: SyncConfig): Promise<boolean> {
    return !!(config.s3Endpoint && config.s3Bucket && config.s3AccessKey);
  },
  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    if (!config.s3Endpoint || !config.s3Bucket) return [];
    const endpoint = config.s3Endpoint.trim().replace(/\/+$/, '');
    const bucket = config.s3Bucket.trim().replace(/^\/+|\/+$/g, '');
    const prefix = `${resolveProfileRemoteBasePath(config).replace(/^\/+|\/+$/g, '')}/`;
    try {
      const res = await fetch(
        `${endpoint}/${bucket}?list-type=2&prefix=${encodeURIComponent(prefix)}`
      );
      if (!res.ok) return [];
      const xml = await res.text();
      const files: RemoteFile[] = [];
      const keyMatches = xml.matchAll(/<Key>([^<]+)<\/Key>/g);
      for (const m of keyMatches) {
        const key = m[1];
        if (!key.startsWith(prefix)) continue;
        const rel = key.slice(prefix.length);
        if (rel && !isTrashedRemotePath(rel)) {
          files.push({ path: rel, content: '', updatedAt: Date.now() });
        }
      }
      return files;
    } catch {
      return [];
    }
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!config.s3Endpoint || !config.s3Bucket || isTrashedRemotePayload(file)) return;
    const key = buildS3ObjectKey(config, file.path);
    const url = buildS3ObjectUrl(config, key);
    const contentType = file.path.toLowerCase().endsWith('.json')
      ? 'application/json'
      : 'text/markdown';
    await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      body: file.content,
    });
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    if (!config.s3Endpoint || !config.s3Bucket) return;
    const key = buildS3ObjectKey(config, path);
    const url = buildS3ObjectUrl(config, key);
    await fetch(url, { method: 'DELETE' });
  },
};
