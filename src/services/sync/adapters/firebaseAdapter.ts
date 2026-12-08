import { collection, doc, getDocs, setDoc, deleteDoc, query, where } from 'firebase/firestore';
import { SyncConfig } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { getFirestoreDb, auth, testConnection, handleFirestoreError, OperationType } from '../../auth/firebaseAuth';
import { isNoteTrashed, isTrashedRemotePath, isTrashedRemotePayload } from '../syncManager';

export const firebaseAdapter: SyncTargetAdapter = {
  name: 'Firebase Cloud Sync',

  async testConnection(_config: SyncConfig): Promise<boolean> {
    return await testConnection();
  },

  async listFiles(_config: SyncConfig): Promise<RemoteFile[]> {
    if (!auth.currentUser) return [];
    const pathForQuery = 'notes';
    try {
      const db = await getFirestoreDb();
      const q = query(collection(db, pathForQuery), where('userId', '==', auth.currentUser.uid));
      const querySnapshot = await getDocs(q);
      const files: RemoteFile[] = [];
      querySnapshot.forEach(d => {
        const data = d.data();
        if (isNoteTrashed(data)) return;
        const path = `${data.notebook ? data.notebook + '/' : ''}${data.title}.md`;
        if (isTrashedRemotePath(path)) return;
        const content = data.content || '';
        files.push({
          path,
          content,
          updatedAt: data.updatedAt || Date.now(),
          rev: String(data.rev || 1),
        });
      });
      return files;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, pathForQuery);
    }
  },

  async uploadFile(_config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!auth.currentUser || isTrashedRemotePayload(file)) return;
    const parts = file.path.split('/');
    const titleWithExt = parts.pop() || file.path;
    const title = titleWithExt.replace('.md', '').replace('.enc', '');
    const notebook = parts.join('/') || '';
    const id = `${auth.currentUser.uid}_${title.toLowerCase().replace(/[^a-z0-9]/g, '_')}`.slice(0, 128);
    const docPath = `notes/${id}`;

    try {
      const db = await getFirestoreDb();
      await setDoc(
        doc(db, 'notes', id),
        {
          id,
          title: title.slice(0, 256),
          content: file.content.slice(0, 1048576),
          notebook: notebook.slice(0, 128),
          tags: [],
          pinned: false,
          trash: false,
          updatedAt: file.updatedAt,
          rev: parseInt(file.rev || '1', 10),
          userId: auth.currentUser.uid,
        },
        { merge: true }
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    }
  },

  async deleteFile(_config: SyncConfig, path: string): Promise<void> {
    if (!auth.currentUser) return;
    const parts = path.split('/');
    const titleWithExt = parts.pop() || path;
    const title = titleWithExt.replace('.md', '').replace('.enc', '');
    const id = `${auth.currentUser.uid}_${title.toLowerCase().replace(/[^a-z0-9]/g, '_')}`.slice(0, 128);
    const docPath = `notes/${id}`;

    try {
      const db = await getFirestoreDb();
      await deleteDoc(doc(db, 'notes', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, docPath);
    }
  },
};
