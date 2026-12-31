import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import {validateProjectScopedIdentifyUrl} from './src/domain/identifyUrl.ts';

export default defineConfig(({mode}) => {
  // BETTER_AUTH_IDENTIFY_URL is the project-scoped client identify ingestion
  // URL from the Better Auth Infrastructure dashboard. Vite only exposes
  // VITE_* variables by default; inject this one narrowly via define so the
  // server-only BETTER_AUTH_API_KEY is never exposed to the browser bundle.
  const env = loadEnv(mode, process.cwd(), '');
  const identifyUrl = (env.BETTER_AUTH_IDENTIFY_URL || process.env.BETTER_AUTH_IDENTIFY_URL || '').trim();
  const publicFounderEmail = (
    env.FOUNDER_EMAIL ||
    env.SUPPORT_OPS_EMAIL ||
    process.env.FOUNDER_EMAIL ||
    process.env.SUPPORT_OPS_EMAIL ||
    'founder@aiazimara.com'
  ).trim() || 'founder@aiazimara.com';
  if (identifyUrl) {
    const identifyProblem = validateProjectScopedIdentifyUrl(identifyUrl);
    if (identifyProblem) {
      // Fail the build rather than silently compiling the shared global
      // Sentinel ingestion endpoint into production bundles. The message is
      // deliberately secret-free.
      throw new Error(identifyProblem);
    }
  } else if (mode === 'production') {
    console.warn('[build] BETTER_AUTH_IDENTIFY_URL is not set; Sentinel will fall back to global ingestion. Set the project-scoped URL in .env or the Render environment.');
  }
  return {
    define: {
      __BETTER_AUTH_IDENTIFY_URL__: JSON.stringify(identifyUrl),
      __BUILD_YEAR__: JSON.stringify(new Date().getUTCFullYear()),
      __PUBLIC_FOUNDER_EMAIL__: JSON.stringify(publicFounderEmail),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist/client');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      outDir: 'dist/client',
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/react-router/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/recharts/')) {
              return 'vendor-charts';
            }
            if (id.includes('node_modules/lucide-react/')) {
              return 'vendor-icons';
            }
            if (id.includes('node_modules/motion/')) {
              return 'vendor-motion';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      allowedHosts: ['aiazimara.com', 'tessera.aiazimara.com', 'localhost', '127.0.0.1', '.aiazimara.com'],
    },
  };
});
