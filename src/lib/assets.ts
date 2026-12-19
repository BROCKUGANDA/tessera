// Centralized client-only image URL constants.
// These are resolved by Vite at build time for bundled assets and by the
// server's static fallback for the unbundled /src/assets tree in production.

export const ASSETS = {
  heroSalon: '/src/assets/images/hero_private_salon_1797639366803.jpg',
  twoDoors: '/src/assets/images/editorial_two_doors_1797639367329.jpg',
  brassToken: '/src/assets/images/editorial_brass_token_1797639368373.jpg',
  atriumLight: '/src/assets/images/editorial_atrium_light_1797639369133.jpg',
  referenceEssay: '/assets/aistudio/162978_c31f80ab.jpg',
} as const;

export type AssetKey = keyof typeof ASSETS;

// Tone presets used by the graceful fallback helper.
export type FallbackTone = 'aubergine' | 'wine' | 'parchment';

const TONE_COLORS: Record<FallbackTone, { from: string; to: string; ink: string }> = {
  aubergine: { from: '#25161F', to: '#140B10', ink: '#F3E7DA' },
  wine: { from: '#533642', to: '#341F28', ink: '#F3E7DA' },
  parchment: { from: '#EAE0D5', to: '#CBB8A6', ink: '#211B1D' },
};

// Reusable graceful CSS/SVG fallback helper.
// Returns an inline SVG data URL that can be used as an <img src> when a
// remote/bundled image fails to load, keeping layout stable and accessible.
export function fallbackImageDataUrl(alt: string, tone: FallbackTone = 'aubergine'): string {
  const { from, to, ink } = TONE_COLORS[tone];
  const safeAlt = (alt || 'Tessera visual').replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] ?? c),
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${from}"/>
      <stop offset="100%" stop-color="${to}"/>
    </linearGradient>
  </defs>
  <rect width="800" height="520" fill="url(#g)"/>
  <text x="40" y="470" font-family="Georgia, serif" font-size="22" fill="${ink}" opacity="0.72">${safeAlt}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// Tailwind utility class fallback (CSS-only, no image request).
export function fallbackSurfaceClass(tone: FallbackTone = 'aubergine'): string {
  if (tone === 'parchment') return 'bg-gradient-to-br from-[#EAE0D5] via-[#DFD1C3] to-[#CBB8A6]';
  if (tone === 'wine') return 'salon-wine-sheet';
  return 'salon-grain';
}

export function resolveAsset(key: AssetKey): string {
  return ASSETS[key];
}