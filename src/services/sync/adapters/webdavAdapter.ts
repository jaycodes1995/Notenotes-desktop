import { SyncConfig } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';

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
      const res = await fetch(config.webdavUrl, {
        method: 'PROPFIND',
        headers: { Authorization: `Basic ${auth}`, Depth: '1' },
      });
      if (!res.ok && res.status !== 207) return [];
      const text = await res.text();
      // Simple parser for WebDAV XML response or fallback mock list
      const files: RemoteFile[] = [];
      const matches = text.matchAll(/<d:href>([^<]+)<\/d:href>/g);
      for (const match of matches) {
        const href = match[1];
        if (href.endsWith('.md') || href.endsWith('.enc')) {
          const name = href.split('/').pop() || href;
          files.push({ path: name, content: '', updatedAt: Date.now() });
        }
      }
      return files;
    } catch {
      return [];
    }
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!config.webdavUrl) return;
    const auth = btoa(`${config.webdavUser || ''}:${config.webdavPass || ''}`);
    const url = `${config.webdavUrl.replace(/\/$/, '')}/${file.path}`;
    await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'text/markdown',
      },
      body: file.content,
    });
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    if (!config.webdavUrl) return;
    const auth = btoa(`${config.webdavUser || ''}:${config.webdavPass || ''}`);
    const url = `${config.webdavUrl.replace(/\/$/, '')}/${path}`;
    await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Basic ${auth}` },
    });
  },
};
