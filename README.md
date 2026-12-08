# NoteNotes

A local-first Markdown knowledge base and note-taking desktop application built with Electron, React, and TypeScript—designed for fast everyday writing, isolated multi-vault profiles, native productivity tools without plugin bloat, and flexible cloud or local backups[cite: 1, 2, 3, 4].

## Features

- **Local-First Performance at Scale:** Uses per-profile IndexedDB databases (`notenotes-db` and `notenotes-db-<profileId>`) as the primary runtime store so typing stays responsive (around 16–32 ms latency) across large vaults without waiting on network calls[cite: 1, 2, 3, 4].
- **Isolated Multi-Profile Vaults:** Create and switch between separate vaults/profiles (such as `main`, `education`, or test vaults) with their own databases, folder trees, per-vault theme/color options, and scoped `NoteNotes_Backup/<profile>/` sync paths[cite: 1, 2, 4].
- **Markdown Editor & Built-In Ergonomics:**
  - Multi-note tabs, live Markdown editing / preview, and smart list continuation[cite: 1, 4].
  - Interactive click-to-type Markdown tables (including a 10×10 hover-grid picker and row/column/table controls)[cite: 1].
  - Custom text-expansion hotstrings (such as `;l;`, `;qn;`, and `;meet;`), find-and-replace, version history snapshots, vault statistics, and duplicate note merging[cite: 1, 4].
  - Quick Note Mover (`Ctrl+Shift+M`) and multi-select bulk actions[cite: 1].
- **Quick Note Mini Window & System Tray:** Always-on-top Quick Note window with profile switching, breadcrumb folder selection, formatting controls, and timestamps, paired with Windows system tray support and optional launch-on-startup (`--hidden` to tray)[cite: 1].
- **Flexible Import & Export:** Import Markdown folders, `.jex`, `.enex`, and `.zip` archives, and export a single profile or an all-profiles `NoteNotes_Backup.zip` archive (`profiles.json` plus per-profile folders).
- **Multi-Target Sync & Safety Guardrails:** Supports **Google Drive** and **Dropbox** (OAuth2 PKCE), **WebDAV**, **S3-compatible** storage, and **Local Folder** mirroring—with **Pause Sync**, **Pull-First** safe defaults, **Push (Local → Cloud)** / **Pull (Cloud → Local)** / **Two-Way Merge** modes, scheduled auto-push intervals, tray sync guards, and deletion/empty-vault safeguards[cite: 1, 2, 3, 4].
- **Auto-Updates & Extensibility:** Supports GitHub Releases auto-updates (`electron-updater`) for public releases, with plans for a community plugin registry (`community-plugins.json` / `note-notes` plugin hooks)[cite: 1, 2, 4].

## How Storage & Sync Work

- **Local First:** Notes, folders, and local images (`imageStore` in IndexedDB) are written locally first so offline work stays fast and self-contained[cite: 1, 3].
- **Portable Markdown Layout:** Synced and exported vaults mirror into `NoteNotes_Backup/<profile>/` using `.md` files and metadata so notes remain readable outside the app[cite: 1, 3, 4].
- **Controlled Outward Sync:** Changes push to configured targets manually or on a scheduled interval when unpaused, keeping each profile's remote folder isolated[cite: 1, 2, 3, 4].

## Platforms & Releases

- **Windows:** Packaged NSIS installer (`.exe`) with GitHub Releases auto-update support (`latest.yml` / `.blockmap`)[cite: 1, 2].
- **Linux:** Packaged `.AppImage` (and optional `.deb`) builds via `electron-builder`[cite: 1, 3].
- **License:** **MIT License**[cite: 1, 2].

## Sync & Setup Notes

- **Google Drive & Dropbox:** Connect your account in **Sync & Backup** using OAuth2 PKCE to sync with `NoteNotes_Backup/<profile>/`[cite: 1, 2].
- **WebDAV, S3 & Local Folder:** Enter your endpoint/credentials or target local folder path directly in **Sync & Backup** (pointing **Local Folder** sync at a OneDrive, Dropbox, or synced directory works without extra OAuth setup)[cite: 1, 2, 3, 4].
