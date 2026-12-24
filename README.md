NoteNotes
Overview
NoteNotes is a local-first Markdown desktop app designed for everyday writing, study notes, and large personal knowledge bases without subscription paywalls or heavy plugin stacks. Notes and media live locally first for fast response times across large vaults, while syncing or exporting cleanly as standard .md files into NoteNotes_Backup/<profile>/.

Features
Local-First Speed at Scale: Uses per-profile IndexedDB databases (notenotes-db and notenotes-db-<profileId>) as the primary runtime store, keeping typing responsive across large vaults without waiting on network calls.

Isolated Multi-Vault Profiles: Create separate vaults/profiles (such as main, education, gaming, or test vaults) with their own databases, folder hierarchies, per-vault theme/color options, and scoped NoteNotes_Backup/<profile>/ sync folders.

Clean 3-Pane Workspace & Unified Options: Features a streamlined layout, collapsible/focused panels, multi-note tabs, Vault Statistics with duplicate merging, a Note Mover (Ctrl+Shift+M), and a unified Options hub covering Note & Editor Options, Hotkeys & Hotstrings, Custom Snippets, Sync & Backup, and Import & Export.

Rich Markdown & Interactive Tables: Supports live Markdown editing and preview, smart list/task continuation, in-note Find & Replace, Version History snapshots, HTML/table-to-Markdown paste, and interactive click-to-type Markdown tables (including a 10×10 grid picker).

Quick Note Mini Window & System Tray: Capture notes fast via Alt+Q or ;qn; in an always-on-top Quick Note popup with profile switching, breadcrumb folder targeting, formatting controls, timestamps, and Windows system tray / optional startup (--hidden) support.

Flexible Import, Export & Sync: Import Markdown folders, .jex, .enex, and .zip archives; export single vaults or an all-profiles NoteNotes_Backup.zip archive; and sync via Google Drive, Dropbox (OAuth2 PKCE), WebDAV, S3-compatible storage, or Local Folder mirroring with Push/Pull controls, scheduled intervals, and safety guardrails.

Auto-Updates: Built-in GitHub Releases auto-updater support via electron-updater for public releases.

Installation & Releases
Download the latest release from the Releases page on GitHub:

Windows: One canonical NSIS installer (`NoteNotes-Setup-<version>-x64.exe`) with automatic update support (`latest.yml` and `.exe.blockmap`).

Linux: One canonical `.AppImage` desktop build (`NoteNotes-<version>-x64.AppImage`) with `latest-linux.yml`.

In-Place Upgrades & Uninstall Safety
Constant identity & scope: `appId` (`com.notenotes.desktop`), NSIS `guid` (`d4a8073e-9990-576a-8966-d8ba3c1f2ccb`), `productName` (`NoteNotes`), `uninstallDisplayName` (`NoteNotes`), and per-user install scope (`perMachine: false`, `allowElevation: false`) stay fixed across every version so updates replace the existing install in place without creating duplicate Windows uninstall entries.

User-data-safe uninstalls: `deleteAppDataOnUninstall` is explicitly set to `false` so upgrading or uninstalling never deletes your local vaults or app data.

Publishing a Single "Latest" Release (No Lingering Drafts)
1. Push a version tag (`git tag vX.Y.Z && git push origin vX.Y.Z`) or run **Actions → Build and Release Desktop Installers → Run workflow** (keep **Publish a single non-draft GitHub Release marked as Latest** checked; uncheck only for an artifacts-only dry run).
2. Both Windows and Linux build jobs run with `--publish never`, verify that exactly one canonical installer plus its updater manifest exists per OS, and upload their bundles as workflow artifacts.
3. Once both builds succeed, a single `publish-release` job creates or updates `vX.Y.Z` as a non-draft release marked **Latest** (`draft: false`, `make_latest: 'true'`). If any old draft releases remain from earlier runs, delete them from GitHub **Releases** (or re-run on that tag to promote it).


Sync & Backups
NoteNotes stores data locally first in IndexedDB (including persistent image storage via imageStore) and mirrors/exports to a portable NoteNotes_Backup/<profile>/ structure containing .md notes and metadata so your notes stay readable outside the app.

Google Drive & Dropbox: Connect through Options → Sync & Backup to sync with NoteNotes_Backup/<profile>/.

WebDAV, S3 & Local Folder: Configure endpoints, credentials, or a local directory (such as a OneDrive or other synced folder) directly in Options → Sync & Backup.

Safety Controls: Supports pausing sync, choosing Push (Local → Cloud) vs. Pull (Cloud → Local) modes, configuring scheduled auto-push intervals, and protecting against accidental bulk wipes.

Editor & Shortcuts
Quick Note: Open with Alt+Q or expand ;qn; while writing.

Hotstrings & Snippets: Use built-in and custom text-expansion hotstrings (such as ;l;, ;qn;, and ;meet;) and reusable snippets.

Note Mover: Move notes cleanly across nested folders with Ctrl+Shift+M using breadcrumb navigation.

Roadmap & Plugins
Daily-Driver Stabilization: Ongoing real-world use, media/import polish, and reliable OAuth token refresh handling.

Community Plugins: Planned extension API and GitHub registry discovery (topic:notenotes-plugin) so contributors and forks can add custom tools and integrations.
