import { SyncConfig } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';

export const localFolderAdapter: SyncTargetAdapter = {
  name: 'Local Folder / FS Access',

  async testConnection(_config: SyncConfig): Promise<boolean> {
    return true; // Local is always available
  },

  async listFiles(_config: SyncConfig): Promise<RemoteFile[]> {
    // In browser environment, we store local folder notes in localStorage/IndexedDB or FS handle
    const stored = localStorage.getItem('notenotes_local_folder_cache');
    if (!stored) return [];
    try {
      return JSON.parse(stored);
    } catch {
      return [];
    }
  },

  async uploadFile(_config: SyncConfig, file: RemoteFile): Promise<void> {
    const files = await this.listFiles(_config);
    const index = files.findIndex(f => f.path === file.path);
    if (index >= 0) {
      files[index] = file;
    } else {
      files.push(file);
    }
    localStorage.setItem('notenotes_local_folder_cache', JSON.stringify(files));
  },

  async deleteFile(_config: SyncConfig, path: string): Promise<void> {
    const files = await this.listFiles(_config);
    const filtered = files.filter(f => f.path !== path);
    localStorage.setItem('notenotes_local_folder_cache', JSON.stringify(filtered));
  },
};
