import { ProfileColorId, SyncConfig, VaultProfile } from '../types/note';

export const PROFILES_REGISTRY_KEY = 'notenotes_profiles_v1';
export const DEFAULT_PROFILE_ID = 'default';
export const DEFAULT_PROFILE_SLUG = 'main';
export const DEFAULT_PROFILE_NAME = 'Main Vault';
export const DEFAULT_ROOT_BACKUP_FOLDER = 'NoteNotes_Backup';

export interface ProfileRegistryState {
  activeProfileId: string;
  profiles: VaultProfile[];
}

export interface ProfileColorPreset {
  id: ProfileColorId;
  label: string;
  dotClass: string;
  badgeClass: string;
  ringClass: string;
}

export const PROFILE_COLOR_PRESETS: ProfileColorPreset[] = [
  {
    id: 'cyan',
    label: 'Cyan',
    dotClass: 'bg-cyan-400',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    ringClass: 'ring-cyan-400',
  },
  {
    id: 'emerald',
    label: 'Emerald',
    dotClass: 'bg-emerald-400',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    ringClass: 'ring-emerald-400',
  },
  {
    id: 'amber',
    label: 'Amber',
    dotClass: 'bg-amber-400',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    ringClass: 'ring-amber-400',
  },
  {
    id: 'violet',
    label: 'Violet',
    dotClass: 'bg-violet-400',
    badgeClass: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    ringClass: 'ring-violet-400',
  },
  {
    id: 'rose',
    label: 'Rose',
    dotClass: 'bg-rose-400',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    ringClass: 'ring-rose-400',
  },
  {
    id: 'blue',
    label: 'Blue',
    dotClass: 'bg-blue-400',
    badgeClass: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    ringClass: 'ring-blue-400',
  },
];

export function getProfileColorPreset(color?: string): ProfileColorPreset {
  return (
    PROFILE_COLOR_PRESETS.find(c => c.id === color) || PROFILE_COLOR_PRESETS[0]
  );
}

export function sanitizeProfileSlug(raw: string): string {
  const cleaned = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48);
  return cleaned || 'vault';
}

function createDefaultProfile(now = Date.now()): VaultProfile {
  return {
    id: DEFAULT_PROFILE_ID,
    slug: DEFAULT_PROFILE_SLUG,
    name: DEFAULT_PROFILE_NAME,
    color: 'cyan',
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeProfile(raw: Partial<VaultProfile>, index: number): VaultProfile {
  const isDefault = raw.id === DEFAULT_PROFILE_ID || (index === 0 && !raw.id);
  const id = isDefault
    ? DEFAULT_PROFILE_ID
    : sanitizeProfileSlug(String(raw.id || raw.slug || raw.name || `vault_${index}`));
  const slug = isDefault
    ? sanitizeProfileSlug(raw.slug || DEFAULT_PROFILE_SLUG)
    : sanitizeProfileSlug(raw.slug || raw.name || id);
  const color = PROFILE_COLOR_PRESETS.some(c => c.id === raw.color)
    ? (raw.color as ProfileColorId)
    : 'cyan';
  return {
    id,
    slug,
    name: String(raw.name || (isDefault ? DEFAULT_PROFILE_NAME : slug)).trim() || 'Vault',
    color,
    createdAt: Number(raw.createdAt || Date.now()),
    updatedAt: Number(raw.updatedAt || Date.now()),
    ...(typeof raw.noteCount === 'number' ? { noteCount: raw.noteCount } : {}),
    ...(typeof raw.pinHash === 'string' && raw.pinHash.trim()
      ? { pinHash: raw.pinHash.trim() }
      : {}),
  };
}

export function readProfileRegistry(): ProfileRegistryState {
  const fallback: ProfileRegistryState = {
    activeProfileId: DEFAULT_PROFILE_ID,
    profiles: [createDefaultProfile()],
  };
  if (typeof window === 'undefined') return fallback;

  try {
    const raw = window.localStorage.getItem(PROFILES_REGISTRY_KEY);
    if (!raw) {
      writeProfileRegistry(fallback);
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<ProfileRegistryState>;
    const rawProfiles = Array.isArray(parsed?.profiles) ? parsed.profiles : [];
    const seenIds = new Set<string>();
    const normalized: VaultProfile[] = [];
    rawProfiles.forEach((p, idx) => {
      if (!p || typeof p !== 'object') return;
      const np = normalizeProfile(p, idx);
      if (!seenIds.has(np.id)) {
        seenIds.add(np.id);
        normalized.push(np);
      }
    });

    if (normalized.length === 0) {
      normalized.push(createDefaultProfile());
    }

    const activeId =
      typeof parsed?.activeProfileId === 'string' &&
      normalized.some(p => p.id === parsed.activeProfileId)
        ? parsed.activeProfileId
        : normalized[0].id;

    return { activeProfileId: activeId, profiles: normalized };
  } catch {
    return fallback;
  }
}

export function writeProfileRegistry(state: ProfileRegistryState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROFILES_REGISTRY_KEY, JSON.stringify(state));
    window.dispatchEvent(new CustomEvent('notenotes:profiles-changed'));
  } catch {
    // Ignore storage quota errors
  }
}

export function listProfiles(): VaultProfile[] {
  return readProfileRegistry().profiles;
}

export function getActiveProfileId(): string {
  return readProfileRegistry().activeProfileId;
}

export function getActiveProfile(): VaultProfile {
  const reg = readProfileRegistry();
  return reg.profiles.find(p => p.id === reg.activeProfileId) || reg.profiles[0];
}

export function getProfileById(profileId: string): VaultProfile | null {
  const reg = readProfileRegistry();
  return reg.profiles.find(p => p.id === profileId) || null;
}

export function setActiveProfileId(profileId: string): VaultProfile {
  const reg = readProfileRegistry();
  const target = reg.profiles.find(p => p.id === profileId) || reg.profiles[0];
  writeProfileRegistry({
    ...reg,
    activeProfileId: target.id,
  });
  return target;
}

export function ensureUniqueProfileSlug(
  desiredSlug: string,
  profiles: VaultProfile[],
  excludeProfileId?: string
): string {
  const base = sanitizeProfileSlug(desiredSlug);
  const existing = new Set(
    profiles.filter(p => p.id !== excludeProfileId).map(p => p.slug.toLowerCase())
  );
  if (!existing.has(base.toLowerCase())) return base;
  let suffix = 2;
  while (existing.has(`${base}-${suffix}`.toLowerCase())) {
    suffix++;
  }
  return `${base}-${suffix}`;
}

export function ensureUniqueProfileId(desiredId: string, profiles: VaultProfile[]): string {
  const base = sanitizeProfileSlug(desiredId) || 'vault';
  const existing = new Set(profiles.map(p => p.id.toLowerCase()));
  if (!existing.has(base.toLowerCase()) && base.toLowerCase() !== DEFAULT_PROFILE_ID) {
    return base;
  }
  let suffix = 2;
  while (existing.has(`${base}-${suffix}`.toLowerCase())) {
    suffix++;
  }
  return `${base}-${suffix}`;
}

export function createProfileRecord(input: {
  name: string;
  slug?: string;
  color?: ProfileColorId;
  pinHash?: string;
  noteCount?: number;
}): VaultProfile {
  const reg = readProfileRegistry();
  const cleanName = input.name.trim() || 'New Vault';
  const uniqueSlug = ensureUniqueProfileSlug(input.slug || cleanName, reg.profiles);
  const uniqueId = ensureUniqueProfileId(uniqueSlug, reg.profiles);
  const now = Date.now();
  const profile: VaultProfile = {
    id: uniqueId,
    slug: uniqueSlug,
    name: cleanName,
    color: input.color || 'emerald',
    createdAt: now,
    updatedAt: now,
    ...(typeof input.noteCount === 'number' ? { noteCount: input.noteCount } : {}),
    ...(input.pinHash ? { pinHash: input.pinHash } : {}),
  };

  writeProfileRegistry({
    ...reg,
    profiles: [...reg.profiles, profile],
  });
  return profile;
}

export function updateProfileRecord(
  profileId: string,
  patch: Partial<Pick<VaultProfile, 'name' | 'color' | 'noteCount' | 'pinHash' | 'slug'>>
): VaultProfile | null {
  const reg = readProfileRegistry();
  let updated: VaultProfile | null = null;
  const nextProfiles = reg.profiles.map(p => {
    if (p.id !== profileId) return p;
    const nextSlug =
      patch.slug !== undefined
        ? ensureUniqueProfileSlug(patch.slug, reg.profiles, profileId)
        : p.slug;
    updated = {
      ...p,
      ...patch,
      slug: nextSlug,
      updatedAt: Date.now(),
    };
    return updated;
  });
  if (updated) {
    writeProfileRegistry({ ...reg, profiles: nextProfiles });
  }
  return updated;
}

export function updateProfileNoteCount(profileId: string, noteCount: number): void {
  const reg = readProfileRegistry();
  const target = reg.profiles.find(p => p.id === profileId);
  if (!target || target.noteCount === noteCount) return;
  const nextProfiles = reg.profiles.map(p =>
    p.id === profileId ? { ...p, noteCount } : p
  );
  writeProfileRegistry({ ...reg, profiles: nextProfiles });
}

export function removeProfileFromRegistry(profileId: string): {
  nextActiveProfile: VaultProfile;
  removed: VaultProfile;
} {
  const reg = readProfileRegistry();
  if (reg.profiles.length <= 1) {
    throw new Error('Cannot delete the last remaining vault profile.');
  }
  const removed = reg.profiles.find(p => p.id === profileId);
  if (!removed) {
    throw new Error('Profile not found.');
  }
  const remaining = reg.profiles.filter(p => p.id !== profileId);
  const nextActive =
    reg.activeProfileId === profileId
      ? remaining.find(p => p.id === DEFAULT_PROFILE_ID) || remaining[0]
      : remaining.find(p => p.id === reg.activeProfileId) || remaining[0];

  writeProfileRegistry({
    activeProfileId: nextActive.id,
    profiles: remaining,
  });

  return { nextActiveProfile: nextActive, removed };
}

/**
 * Generates profile-isolated localStorage keys: `nn_<profileId>_<key>`
 */
export function getProfileStorageKey(profileId: string, key: string): string {
  return `nn_${profileId}_${key}`;
}

export function readProfileLocalStorage(
  profileId: string,
  key: string,
  legacyDefaultKey?: string
): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const scopedKey = getProfileStorageKey(profileId, key);
    const val = window.localStorage.getItem(scopedKey);
    if (val !== null) return val;
    if (profileId === DEFAULT_PROFILE_ID && legacyDefaultKey) {
      return window.localStorage.getItem(legacyDefaultKey);
    }
    return null;
  } catch {
    return null;
  }
}

export function writeProfileLocalStorage(
  profileId: string,
  key: string,
  value: string,
  legacyDefaultKey?: string
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getProfileStorageKey(profileId, key), value);
    if (profileId === DEFAULT_PROFILE_ID && legacyDefaultKey) {
      window.localStorage.setItem(legacyDefaultKey, value);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function removeProfileLocalStorage(
  profileId: string,
  key: string,
  legacyDefaultKey?: string
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getProfileStorageKey(profileId, key));
    if (profileId === DEFAULT_PROFILE_ID && legacyDefaultKey) {
      window.localStorage.removeItem(legacyDefaultKey);
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearAllProfileLocalStorage(profileId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const prefix = `nn_${profileId}_`;
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getOrCreateProfileE2eeSalt(profileId: string): string {
  const existing = readProfileLocalStorage(profileId, 'e2ee_salt');
  if (existing) return existing;
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = typeof btoa === 'function' ? btoa(bin) : '';
  writeProfileLocalStorage(profileId, 'e2ee_salt', b64);
  return b64;
}

export async function hashProfilePin(profileId: string, pin: string): Promise<string> {
  const cleanPin = pin.trim();
  if (!cleanPin) return '';
  const payload = `notenotes_pin:${profileId}:${cleanPin}`;
  const encoded = new TextEncoder().encode(payload);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return btoa(payload);
}

export async function verifyProfilePin(profile: VaultProfile, pin: string): Promise<boolean> {
  if (!profile.pinHash) return true;
  const candidate = await hashProfilePin(profile.id, pin);
  return candidate === profile.pinHash;
}

export function resolveBackupRootFolderName(config?: SyncConfig | null): string {
  const raw = (config?.rootBackupFolder || DEFAULT_ROOT_BACKUP_FOLDER).trim();
  const clean = raw.replace(/^\/+|\/+$/g, '').replace(/\\/g, '/');
  return clean || DEFAULT_ROOT_BACKUP_FOLDER;
}

export function resolveProfileSlugFromConfig(config?: SyncConfig | null): string {
  if (config?.profileSlug?.trim()) {
    return sanitizeProfileSlug(config.profileSlug);
  }
  return getActiveProfile().slug;
}

/**
 * Resolves the exact isolated cloud base subpath for a profile:
 * e.g. `"NoteNotes_Backup/main"` or `"NoteNotes_Backup/test-import"`.
 */
export function resolveProfileRemoteBasePath(
  config?: SyncConfig | null,
  explicitSlug?: string
): string {
  const root = resolveBackupRootFolderName(config);
  const slug = explicitSlug ? sanitizeProfileSlug(explicitSlug) : resolveProfileSlugFromConfig(config);
  return `${root}/${slug}`;
}
