import { Note, SyncConfig } from '../../types/note';

export interface RemoteFile {
  path: string; // e.g. "Work/MyNote.md"
  content: string;
  updatedAt: number;
  rev?: string;
}

export interface SyncTargetAdapter {
  name: string;
  testConnection(config: SyncConfig): Promise<boolean>;
  listFiles(config: SyncConfig): Promise<RemoteFile[]>;
  uploadFile(config: SyncConfig, file: RemoteFile): Promise<void>;
  deleteFile(config: SyncConfig, path: string): Promise<void>;
}
