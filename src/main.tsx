import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

try {
  if (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    window.location.protocol !== 'file:'
  ) {
    registerSW({immediate: true});
  }
} catch {
  // Ignore SW registration failure in legacy WebViews or restricted modes
}

createRoot(document.getElementById('root')!).render(<App />);
