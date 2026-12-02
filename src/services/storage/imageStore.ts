import { openDB, deleteDB, IDBPDatabase } from 'idb';
import { DEFAULT_PROFILE_ID, getActiveProfileId } from '../profileManager';

export const IMAGE_URI_PREFIX = 'notenotes-img://';
export const SUPPORTED_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;
export const SUPPORTED_IMAGE_ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.svg,.bmp,image/*';

export interface StoredImageRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  fileName?: string;
  size: number;
  createdAt: number;
  driveFileId?: string;
}

interface NoteNotesImageDB {
  images: {
    key: string;
    value: StoredImageRecord;
    indexes: {
      'by-driveFileId': string;
    };
  };
}

const DEFAULT_IMAGE_DB_NAME = 'notenotes_images_db';
const DB_VERSION = 1;

let activeImageProfileId: string | null = null;
let dbPromise: Promise<IDBPDatabase<NoteNotesImageDB>> | null = null;
const objectUrlCache = new Map<string, string>();
const inFlightResolutions = new Map<string, Promise<string>>();

export function getImageDbNameForProfile(profileId: string): string {
  return !profileId || profileId === DEFAULT_PROFILE_ID
    ? DEFAULT_IMAGE_DB_NAME
    : `notenotes_images_db_${profileId}`;
}

function revokeAllCachedObjectUrls(): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const url of objectUrlCache.values()) {
      if (url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    }
  }
  objectUrlCache.clear();
  inFlightResolutions.clear();
}

export async function openImageDbByName(dbName: string): Promise<IDBPDatabase<NoteNotesImageDB>> {
  return openDB<NoteNotesImageDB>(dbName, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('images')) {
        const store = db.createObjectStore('images', { keyPath: 'id' });
        store.createIndex('by-driveFileId', 'driveFileId', { unique: false });
      }
    },
  });
}

export async function setActiveImageStoreProfile(profileId: string): Promise<void> {
  const nextId = profileId || DEFAULT_PROFILE_ID;
  if (activeImageProfileId === nextId && dbPromise) return;
  revokeAllCachedObjectUrls();
  if (dbPromise) {
    try {
      const prevDb = await dbPromise;
      prevDb.close();
    } catch {
      // Ignore close errors
    }
    dbPromise = null;
  }
  activeImageProfileId = nextId;
}

function getImageDb(): Promise<IDBPDatabase<NoteNotesImageDB>> {
  const targetProfileId = activeImageProfileId || getActiveProfileId();
  if (activeImageProfileId !== targetProfileId) {
    activeImageProfileId = targetProfileId;
    dbPromise = null;
  }
  if (!dbPromise) {
    dbPromise = openImageDbByName(getImageDbNameForProfile(targetProfileId));
  }
  return dbPromise;
}

export function isSupportedImageFile(name: string, mimeType?: string): boolean {
  const cleanName = (name || '').trim();
  const lowerMime = (mimeType || '').trim().toLowerCase();
  if (lowerMime.startsWith('image/')) return true;
  return SUPPORTED_IMAGE_EXT_RE.test(cleanName);
}

export function extractImageIdFromUri(src?: string | null): string | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (!trimmed.startsWith(IMAGE_URI_PREFIX)) return null;
  const rawId = trimmed.slice(IMAGE_URI_PREFIX.length).split(/[?#]/)[0].trim();
  if (!rawId) return null;
  try {
    return decodeURIComponent(rawId);
  } catch {
    return rawId;
  }
}

export function buildNoteImageUri(imageId: string): string {
  return `${IMAGE_URI_PREFIX}${imageId}`;
}

export function getCachedImageObjectUrl(imageId: string): string | undefined {
  return objectUrlCache.get(imageId);
}

function generateImageId(driveFileId?: string): string {
  if (driveFileId) {
    return `gdrive_img_${driveFileId}`;
  }
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `img_${crypto.randomUUID()}`;
  }
  return `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function inferImageMimeType(fileName?: string, fallbackMime?: string): string {
  if (fallbackMime && fallbackMime.toLowerCase().startsWith('image/')) {
    return fallbackMime;
  }
  const lower = (fileName || '').trim().toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/png';
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to read image blob as data URL'));
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

export async function saveImageBlob(
  blob: Blob,
  options?: {
    imageId?: string;
    fileName?: string;
    driveFileId?: string;
    mimeType?: string;
  }
): Promise<string> {
  const db = await getImageDb();
  const mimeType = inferImageMimeType(options?.fileName, options?.mimeType || blob.type);
  const normalizedBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });

  let targetId = options?.imageId?.trim();
  if (!targetId && options?.driveFileId) {
    const existing = await db.getFromIndex('images', 'by-driveFileId', options.driveFileId);
    targetId = existing?.id || generateImageId(options.driveFileId);
  }
  if (!targetId) {
    targetId = generateImageId();
  }

  const record: StoredImageRecord = {
    id: targetId,
    blob: normalizedBlob,
    mimeType,
    fileName: options?.fileName,
    size: normalizedBlob.size,
    createdAt: Date.now(),
    ...(options?.driveFileId ? { driveFileId: options.driveFileId } : {}),
  };

  await db.put('images', record);

  const prevUrl = objectUrlCache.get(targetId);
  if (prevUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(prevUrl);
    objectUrlCache.delete(targetId);
  }

  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    objectUrlCache.set(targetId, URL.createObjectURL(normalizedBlob));
  }

  return targetId;
}

export async function getImageRecord(imageId: string): Promise<StoredImageRecord | null> {
  if (!imageId) return null;
  const db = await getImageDb();
  return (await db.get('images', imageId)) ?? null;
}

export async function getImageByDriveFileId(driveFileId: string): Promise<StoredImageRecord | null> {
  if (!driveFileId) return null;
  const db = await getImageDb();
  return (await db.getFromIndex('images', 'by-driveFileId', driveFileId)) ?? null;
}

export async function resolveImageUrl(src: string): Promise<string> {
  const imageId = extractImageIdFromUri(src);
  if (!imageId) return src;

  const cached = objectUrlCache.get(imageId);
  if (cached) return cached;

  const existingPromise = inFlightResolutions.get(imageId);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
      const record = await getImageRecord(imageId);
      if (!record || !record.blob) return '';

      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(record.blob);
        objectUrlCache.set(imageId, url);
        return url;
      }

      const dataUrl = await blobToDataUrl(record.blob);
      objectUrlCache.set(imageId, dataUrl);
      return dataUrl;
    } finally {
      inFlightResolutions.delete(imageId);
    }
  })();

  inFlightResolutions.set(imageId, promise);
  return promise;
}

export async function clearAllStoredImages(): Promise<void> {
  revokeAllCachedObjectUrls();
  const db = await getImageDb();
  await db.clear('images');
}

export async function cloneImageStore(
  sourceProfileId: string,
  targetProfileId: string
): Promise<number> {
  if (sourceProfileId === targetProfileId) return 0;
  const srcDb = await openImageDbByName(getImageDbNameForProfile(sourceProfileId));
  const dstDb = await openImageDbByName(getImageDbNameForProfile(targetProfileId));
  try {
    const records = await srcDb.getAll('images');
    const tx = dstDb.transaction('images', 'readwrite');
    await tx.store.clear();
    for (const rec of records) {
      // Strip source driveFileId so cloned image records remain cleanly isolated
      await tx.store.put({
        ...rec,
        driveFileId: undefined,
      });
    }
    await tx.done;
    return records.length;
  } finally {
    srcDb.close();
    dstDb.close();
  }
}

export async function deleteProfileImageDb(profileId: string): Promise<void> {
  if (activeImageProfileId === profileId) {
    revokeAllCachedObjectUrls();
    if (dbPromise) {
      try {
        const current = await dbPromise;
        current.close();
      } catch {
        // Ignore close errors
      }
      dbPromise = null;
    }
  }
  try {
    await deleteDB(getImageDbNameForProfile(profileId));
  } catch {
    // Ignore delete errors if DB was never created
  }
}

export async function getAllImagesForProfile(profileId: string): Promise<StoredImageRecord[]> {
  const db = await openImageDbByName(getImageDbNameForProfile(profileId));
  try {
    return await db.getAll('images');
  } finally {
    db.close();
  }
}

export async function saveImageBlobForProfile(
  profileId: string,
  blob: Blob,
  options?: {
    imageId?: string;
    fileName?: string;
    driveFileId?: string;
    mimeType?: string;
  }
): Promise<string> {
  const db = await openImageDbByName(getImageDbNameForProfile(profileId));
  try {
    const mimeType = inferImageMimeType(options?.fileName, options?.mimeType || blob.type);
    const normalizedBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });

    let targetId = options?.imageId?.trim();
    if (!targetId && options?.driveFileId) {
      const existing = await db.getFromIndex('images', 'by-driveFileId', options.driveFileId);
      targetId = existing?.id || generateImageId(options.driveFileId);
    }
    if (!targetId) {
      targetId = generateImageId();
    }

    const record: StoredImageRecord = {
      id: targetId,
      blob: normalizedBlob,
      mimeType,
      fileName: options?.fileName,
      size: normalizedBlob.size,
      createdAt: Date.now(),
      ...(options?.driveFileId ? { driveFileId: options.driveFileId } : {}),
    };

    await db.put('images', record);

    if (activeImageProfileId === profileId) {
      const prevUrl = objectUrlCache.get(targetId);
      if (prevUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(prevUrl);
        objectUrlCache.delete(targetId);
      }
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        objectUrlCache.set(targetId, URL.createObjectURL(normalizedBlob));
      }
    }

    return targetId;
  } finally {
    db.close();
  }
}

