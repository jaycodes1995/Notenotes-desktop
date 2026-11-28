import React, { useEffect, useRef } from 'react';
import { X, Share2 } from 'lucide-react';
import { Note } from '../types/note';

interface KnowledgeGraphModalProps {
  isOpen: boolean;
  onClose: () => void;
  notes: Note[];
  onSelectNote: (id: string) => void;
}

export const KnowledgeGraphModal: React.FC<KnowledgeGraphModalProps> = ({
  isOpen,
  onClose,
  notes,
  onSelectNote,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!isOpen || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = canvas.parentElement?.clientWidth || 800;
    canvas.height = canvas.parentElement?.clientHeight || 600;

    // Build nodes & links
    const validNotes = notes.filter(n => !n.trash);
    const graphNodes = validNotes.map((n, i) => ({
      id: n.id,
      title: n.title,
      x: canvas.width / 2 + (Math.random() - 0.5) * 300,
      y: canvas.height / 2 + (Math.random() - 0.5) * 300,
      vx: 0,
      vy: 0,
    }));

    const graphLinks: { source: string; target: string }[] = [];
    validNotes.forEach(note => {
      const matches = note.content.matchAll(/\[\[([^\]]+)\]\]/g);
      for (const m of matches) {
        const targetTitle = m[1].toLowerCase();
        const targetNote = validNotes.find(n => n.title.toLowerCase() === targetTitle);
        if (targetNote) {
          graphLinks.push({ source: note.id, target: targetNote.id });
        }
      }
    });

    let animationId: number;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Simple force simulation step
      for (let i = 0; i < graphNodes.length; i++) {
        for (let j = i + 1; j < graphNodes.length; j++) {
          const dx = graphNodes[j].x - graphNodes[i].x;
          const dy = graphNodes[j].y - graphNodes[i].y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          if (dist < 100) {
            const force = (100 - dist) / dist * 0.05;
            graphNodes[i].vx -= dx * force;
            graphNodes[i].vy -= dy * force;
            graphNodes[j].vx += dx * force;
            graphNodes[j].vy += dy * force;
          }
        }
      }

      // Center gravity
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      graphNodes.forEach(node => {
        node.vx += (cx - node.x) * 0.005;
        node.vy += (cy - node.y) * 0.005;
        node.vx *= 0.85;
        node.vy *= 0.85;
        node.x += node.vx;
        node.y += node.vy;
      });

      // Draw links
      ctx.strokeStyle = '#3f3f46';
      ctx.lineWidth = 1;
      graphLinks.forEach(link => {
        const s = graphNodes.find(n => n.id === link.source);
        const t = graphNodes.find(n => n.id === link.target);
        if (s && t) {
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(t.x, t.y);
          ctx.stroke();
        }
      });

      // Draw nodes
      graphNodes.forEach(node => {
        ctx.fillStyle = '#06b6d4';
        ctx.beginPath();
        ctx.arc(node.x, node.y, 6, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#a1a1aa';
        ctx.font = '11px sans-serif';
        ctx.fillText(node.title, node.x + 10, node.y + 4);
      });

      animationId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animationId);
    };
  }, [isOpen, notes]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-6">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-4xl h-[80vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white">
            <Share2 size={18} className="text-cyan-400" />
            <span>Knowledge Graph (WikiLinks Network)</span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white">
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 relative bg-zinc-950 overflow-hidden">
          <canvas ref={canvasRef} className="w-full h-full cursor-grab" />
        </div>
      </div>
    </div>
  );
};
