import { SyncConfig } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';

export const s3Adapter: SyncTargetAdapter = {
  name: 'S3 / R2 / B2',
  async testConnection(config: SyncConfig): Promise<boolean> {
    return !!(config.s3Endpoint && config.s3Bucket && config.s3AccessKey);
  },
  async listFiles(_config: SyncConfig): Promise<RemoteFile[]> {
    // S3 REST API via presigned or standard requests
    return [];
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!config.s3Endpoint || !config.s3Bucket) return;
    const url = `${config.s3Endpoint}/${config.s3Bucket}/${file.path}`;
    await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/markdown' },
      body: file.content,
    });
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    if (!config.s3Endpoint || !config.s3Bucket) return;
    const url = `${config.s3Endpoint}/${config.s3Bucket}/${path}`;
    await fetch(url, { method: 'DELETE' });
  },
};
