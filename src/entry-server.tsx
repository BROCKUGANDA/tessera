// SSR entry point (scaffold). Full server-side rendering of the React Router 7
// application requires migrating to React Router's framework mode (Remix-style
// data routers). This module provides the render hook used by the SSR build
// and falls back to client rendering in production until migration is complete.

import { renderToString } from 'react-dom/server';
import App from './App';

export function render(_url: string): string {
  try {
    return renderToString(<App />);
  } catch {
    return '<div id="root"></div>';
  }
}

export default render;