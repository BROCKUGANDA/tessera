import {createRoot, hydrateRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// The splash background in index.html only covers the pre-JS flash; drop it before the
// first React commit so themed pages paint with their own canvas colour.
document.body.removeAttribute('style');

const root = document.getElementById('root');
if (!root) throw new Error('Tessera root element is missing.');

// Public routes arrive with server-rendered markup and hydrate. Auth/app/checkout
// routes arrive as an empty shell and are created client-side.
if (root.hasChildNodes()) {
  hydrateRoot(root, <App />);
} else {
  createRoot(root).render(<App />);
}
