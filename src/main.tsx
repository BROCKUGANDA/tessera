import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// The splash background in index.html only covers the pre-JS flash; drop it before the
// first React commit so themed pages paint with their own canvas colour.
document.body.removeAttribute('style');

createRoot(document.getElementById('root')!).render(<App />);
