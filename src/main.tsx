import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { QuickNoteMiniWindow } from './components/QuickNoteMiniWindow.tsx';
import { applyLowPerformanceModeRootClass } from './services/performanceMode.ts';
import './index.css';

applyLowPerformanceModeRootClass();

const isQuickNoteMode =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('mode') === 'quick-note';

createRoot(document.getElementById('root')!).render(
  isQuickNoteMode ? <QuickNoteMiniWindow mode="window" /> : <App />
);
