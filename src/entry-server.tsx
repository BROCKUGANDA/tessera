import { Suspense } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { Writable } from 'node:stream';
import { AppProviders, AppRoutes, LoadingScreen } from './App';
import { SeoManager } from './components/layout/SeoManager';

/**
 * Render a public route to an HTML string. Only PUBLIC_ROUTES are sent here;
 * authenticated app/auth/checkout routes remain CSR.
 */
export async function render(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let html = '';
    const writable = new Writable({
      write(chunk, _encoding, callback) {
        html += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        callback();
      },
    });
    writable.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(html);
    });
    writable.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    const { pipe } = renderToPipeableStream(
      <AppProviders>
        <StaticRouter location={url}>
          <SeoManager />
          <Suspense fallback={<LoadingScreen label="Loading room…" />}>
            <AppRoutes />
          </Suspense>
        </StaticRouter>
      </AppProviders>,
      {
        onAllReady() {
          pipe(writable);
        },
        onError(err) {
          if (settled) return;
          settled = true;
          reject(err);
        },
      },
    );
  });
}
