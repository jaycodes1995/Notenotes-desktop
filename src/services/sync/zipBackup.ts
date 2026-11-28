import JSZip from 'jszip';
import { Note } from '../../types/note';

export async function exportVaultZip(notes: Note[]): Promise<Blob> {
  const zip = new JSZip();
  const folder = zip.folder('NoteNotes_Vault');
  for (const note of notes) {
    const filename = `${note.notebook ? note.notebook + '/' : ''}${note.title.replace(/[/\\?%*:|"<>]/g, '_')}.md`;
    const frontmatter = `---\ntitle: "${note.title}"\nnotebook: "${note.notebook}"\ntags: [${note.tags.map((t: string) => `"${t}"`).join(', ')}]\npinned: ${note.pinned}\nupdatedAt: ${note.updatedAt}\nrev: ${note.rev}\n---\n\n`;
    folder?.file(filename, frontmatter + note.content);
  }
  return await zip.generateAsync({ type: 'blob' });
}

export async function importVaultZip(file: File): Promise<Note[]> {
  const zip = new JSZip();
  const loadedZip = await zip.loadAsync(file);
  const notes: Note[] = [];

  for (const [path, zipEntry] of Object.entries(loadedZip.files)) {
    if (zipEntry.dir || !path.endsWith('.md')) continue;
    const text = await zipEntry.async('text');
    
    // Parse frontmatter
    let title = path.split('/').pop()?.replace('.md', '') || 'Untitled';
    let notebook = path.includes('/') ? path.substring(0, path.lastIndexOf('/')) : 'Inbox';
    let tags: string[] = [];
    let pinned = false;
    let updatedAt = Date.now();
    let rev = 1;
    let content = text;

    if (text.startsWith('---')) {
      const endIdx = text.indexOf('---', 3);
      if (endIdx > 0) {
        const fm = text.substring(3, endIdx);
        content = text.substring(endIdx + 3).trim();
        
        const titleMatch = fm.match(/title:\s*"([^"]+)"/);
        if (titleMatch) title = titleMatch[1];

        const nbMatch = fm.match(/notebook:\s*"([^"]+)"/);
        if (nbMatch) notebook = nbMatch[1];

        const pinnedMatch = fm.match(/pinned:\s*(true|false)/);
        if (pinnedMatch) pinned = pinnedMatch[1] === 'true';

        const updatedMatch = fm.match(/updatedAt:\s*(\d+)/);
        if (updatedMatch) updatedAt = parseInt(updatedMatch[1], 10);
      }
    }

    notes.push({
      id: Math.random().toString(36).substring(2, 11),
      title,
      content,
      notebook,
      tags,
      pinned,
      trash: false,
      updatedAt,
      rev,
    });
  }

  return notes;
}
