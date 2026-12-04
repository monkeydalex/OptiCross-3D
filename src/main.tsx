import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { prefetchExportTools } from './utils/exportOnDemand';

createRoot(document.getElementById('root')!).render(<App />);

// PWA : installation et mode hors ligne. Seulement sur le build de production,
// pour que le serveur de développement ne serve jamais une version en cache.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .catch((err) => console.error('Service worker non enregistré :', err));
    prefetchExportTools();
  });
}
