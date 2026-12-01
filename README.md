NoteNotes (Windows Desktop & Android Companion)
NoteNotes is an ultra-fast, local-first Markdown knowledge ecosystem built for Windows Desktop and Android that combines plain .md file ownership with Joplin’s structured notebook hierarchy, rich inline editing, tasks, and encrypted cross-device backup.
Both editions stay seamlessly in sync through a shared NoteNotes_Backup folder format—so notes, nested notebooks, #tags, checklists, interactive tables, and inline images created on your PC appear automatically on your phone (and vice versa) with optional End-to-End Encryption.

🖥️ Windows Desktop vs. 📱 Android Companion
Feature
Windows Desktop (NoteNotes Desktop)
Android Companion (NoteNotes Android)
Tech Stack
React 18, TypeScript, Tailwind CSS, CodeMirror 6, Electron
Kotlin, Jetpack Compose, Material 3, Room SQLite (FTS4)
Local Storage
IndexedDB (idb) with $O(1)$ single-note updates
Room SQLite + FTS4 full-text search with $O(1)$ projections
Workspace UX
3-Pane workspace, multi-note tabs, hover toolbar, Inspector & TOC
4-tab bottom bar (Notes, Notebooks, Tasks, Sync), swipe cards, sticky keyboard bar
Table Editing
Click-to-type interactive Markdown grids with Tab navigation
Touch-editable Markdown table cards with + Row / + Col controls
Media & Snippets
Clipboard/drag-and-drop images (notenotes-img://) & text hotstrings
Gallery/camera inline images & custom text-expansion hotstrings
Vault Tools
Global Tasks, Command Palette (Ctrl+K), Vault Stats & SHA-256 deduplication
Global Tasks, Vault Stats & SHA-256 deduplication, Android Share Sheet target
Universal Import
Joplin (.jex), Evernote (.enex), Obsidian/Notion .zip, .md folders
Joplin (.jex), Evernote (.enex), Obsidian/Notion .zip, .md folders (SAF)
Security & Privacy
Web Crypto PBKDF2 + AES-GCM-256 E2EE, safe additive backup
Android Keystore (EncryptedSharedPreferences), Biometric/PIN lock, FLAG_SECURE, E2EE


✨ Shared Core Capabilities
📝 Rich Live Markdown & Interactive Tables
Live Inline Markdown Editing: Styled headings, bold/italic typography, blockquotes, code blocks, horizontal rules, and one-tap interactive - [ ] / - [x] task checkboxes.
Interactive Touch & Click Tables: GFM Markdown tables (| col | col |) render as interactive grids right inside Edit mode so you never have to wrestle with raw pipe characters.
Custom Text-Expansion Hotstrings: Define personal snippets (e.g., ;meet;, ;tbl;, ;new;) that expand automatically into full templates as you type.
Version History Snapshots: Automatic revision snapshots before major edits, duplicate merges, or cloud sync overwrites so you can inspect and restore prior versions anytime.
🗂️ Notebook Organization & Vault Tools
Hierarchical Notebooks & #tags: Organize thousands of notes across nested folders, pinned favorites, and global tags with sub-50ms responsiveness even past 2,000+ notes (600,000+ words).
Global Task Aggregator: Automatically scans - [ ] and - [x] checkboxes across your entire vault so you can track and complete tasks from one unified view.
Universal Importer: Migrate existing vaults from Joplin (.jex), Obsidian, Notion, Evernote (.enex), or plain .md / .zip archives.
☁️ Cross-Device NoteNotes_Backup Sync & Security
Pluggable Multi-Cloud & Local Sync: Syncs plain .md files (with YAML frontmatter) or encrypted .enc files, manifest.json, and images/ inside a shared NoteNotes_Backup folder across Google Drive, OneDrive, Dropbox, WebDAV / Nextcloud, S3-Compatible storage, or Local / Syncthing folders.
Non-Destructive Additive Sync: Built-in guardrails prevent fresh installs or offline devices from wiping remote or local vaults, with automatic conflict copies (<Title> (Conflict - Windows/Android)) on simultaneous offline edits.
Cross-Platform End-to-End Encryption: Standard PBKDF2-HMAC-SHA256 (100,000 iterations) + AES-GCM-256 encryption is byte-for-byte compatible between Web Crypto (Windows) and Android Keystore/JCA (Android).

⌨️ Windows Desktop Shortcuts
Shortcut
Action
Ctrl + K
Open Command Palette
Ctrl + N
Create New Note
Ctrl + B / Ctrl + I
Bold / Italic
Ctrl + Shift + L
Toggle Bullet List (- )
Ctrl + Shift + O
Toggle Numbered List (1. )
Ctrl + Shift + X
Toggle Checklist (- [ ])
Ctrl + 1 / 2 / 3
Toggle H1 / H2 / H3 Heading
Middle-Click Tab
Close Open Note Tab


🚀 Getting Started & Building
1. Windows Desktop (Electron + Vite)
# Install dependencies
npm install

# Run locally in development
npm run dev

# Build web bundle and package Windows .exe installer
npm run build
npm run dist
2. Android Companion (Kotlin + Jetpack Compose)
Open the Android project in Android Studio (or build via Gradle CLI).
Configure your OAuth Client ID (if using Google Drive / OneDrive) and build the APK/AAB:
# Build debug APK or signed release bundle
./gradlew assembleDebug
./gradlew bundleRelease
Sign in to the same cloud provider (e.g., Google Drive) in Sync Settings to connect automatically to your existing NoteNotes_Backup folder.

📄 License
This project is open-source and available under the MIT License.
