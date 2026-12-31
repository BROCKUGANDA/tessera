import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import heroWide480 from '../assets/images/hero_private_salon_1797639366803-480.webp';
import heroWide768 from '../assets/images/hero_private_salon_1797639366803-768.webp';
import heroWide1024 from '../assets/images/hero_private_salon_1797639366803-1024.webp';
import heroWide1376 from '../assets/images/hero_private_salon_1797639366803-1376.webp';
import heroPortrait480 from '../assets/images/hero_private_salon_1797639366803-portrait-480.webp';
import heroPortrait768 from '../assets/images/hero_private_salon_1797639366803-portrait-768.webp';
import heroPortrait1080 from '../assets/images/hero_private_salon_1797639366803-portrait-1080.webp';

/**
 * Shared image registry.
 *
 * The hero variants are imported through Vite so the production build emits
 * content-hashed, immutable URLs (regenerate with scripts/optimize-hero.py).
 * The editorial images below are still served from the copied src/assets tree;
 * each carries an intrinsic width/height so lazy loading reserves its box.
 */
export const ASSETS = {
  heroSalon: heroWide1376,
  twoDoors: '/src/assets/images/editorial_two_doors_1797639367329.webp',
  brassToken: '/src/assets/images/editorial_brass_token_1797639368373.webp',
  atriumLight: '/src/assets/images/editorial_atrium_light_1797639369133.webp',
  referenceEssay: '/assets/aistudio/162978_c31f80ab.jpg',
} as const;

interface ImageDimensions {
  width: number;
  height: number;
}

/** Intrinsic dimensions for the registry images (used for width/height attributes). */
const IMAGE_DIMENSIONS: Record<string, ImageDimensions> = {
  [ASSETS.twoDoors]: { width: 1200, height: 896 },
  [ASSETS.brassToken]: { width: 1200, height: 896 },
  [ASSETS.atriumLight]: { width: 1376, height: 768 },
  [ASSETS.referenceEssay]: { width: 1080, height: 1350 },
};

/* -------------------------------------------------------------------------- */
/* Hero                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Art direction for the full-bleed hero:
 * - below 640px the hero box is portrait, so phones get a centre-cropped portrait
 *   frame (same object-cover/object-center framing) instead of a ~1540px-wide
 *   landscape image squeezed through object-cover;
 * - from 640px up the original wide frame is used.
 * Both srcsets use `sizes="100vw"`; regenerate the files with scripts/optimize-hero.py.
 */
const HERO_PORTRAIT_MEDIA = '(max-width: 639px)';
const HERO_WIDE_MEDIA = '(min-width: 640px)';
const HERO_SIZES = '100vw';
const HERO_PORTRAIT_SRCSET = `${heroPortrait480} 480w, ${heroPortrait768} 768w, ${heroPortrait1080} 1080w`;
const HERO_WIDE_SRCSET = `${heroWide480} 480w, ${heroWide768} 768w, ${heroWide1024} 1024w, ${heroWide1376} 1376w`;

/**
 * The priority hero image is always painted at opacity 1 from the server HTML
 * (never gated on JS/hydration). React 19 skips its automatic <img> preload for
 * images inside <picture>, so the two media-scoped preload links below give
 * exactly one effective preload per viewport, using the same hashed srcset.
 */
export function HeroPicture({
  alt,
  className,
  imgClassName,
}: {
  alt: string;
  className?: string;
  imgClassName?: string;
}) {
  const hasExplicitPosition = /\b(absolute|fixed|sticky)\b/.test(className ?? '');
  return (
    <>
      <link
        rel="preload"
        as="image"
        type="image/webp"
        media={HERO_PORTRAIT_MEDIA}
        imageSrcSet={HERO_PORTRAIT_SRCSET}
        imageSizes={HERO_SIZES}
        fetchPriority="high"
        referrerPolicy="no-referrer"
      />
      <link
        rel="preload"
        as="image"
        type="image/webp"
        media={HERO_WIDE_MEDIA}
        imageSrcSet={HERO_WIDE_SRCSET}
        imageSizes={HERO_SIZES}
        fetchPriority="high"
        referrerPolicy="no-referrer"
      />
      <figure className={clsx('m-0 overflow-hidden salon-grain', !hasExplicitPosition && 'relative', className)}>
        <picture>
          <source media={HERO_PORTRAIT_MEDIA} type="image/webp" srcSet={HERO_PORTRAIT_SRCSET} sizes={HERO_SIZES} />
          <source media={HERO_WIDE_MEDIA} type="image/webp" srcSet={HERO_WIDE_SRCSET} sizes={HERO_SIZES} />
          <img
            src={heroWide1376}
            srcSet={HERO_WIDE_SRCSET}
            sizes={HERO_SIZES}
            alt={alt}
            width={1376}
            height={768}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            referrerPolicy="no-referrer"
            className={clsx('h-full w-full object-cover object-center', imgClassName)}
          />
        </picture>
      </figure>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Editorial imagery                                                           */
/* -------------------------------------------------------------------------- */

interface EditorialImageProps {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  caption?: string;
  priority?: boolean;
  tone?: 'aubergine' | 'wine' | 'parchment';
  width?: number;
  height?: number;
}

export function EditorialImage({
  src,
  alt,
  className,
  imgClassName,
  caption,
  priority = false,
  tone = 'aubergine',
  width,
  height,
}: EditorialImageProps) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const fallbackBg =
    tone === 'parchment'
      ? 'bg-gradient-to-br from-[#EAE0D5] via-[#DFD1C3] to-[#CBB8A6]'
      : tone === 'wine'
        ? 'salon-wine-sheet'
        : 'salon-grain';

  const hasExplicitPosition = /\b(absolute|fixed|sticky)\b/.test(className ?? '');
  const dims = width && height ? { width, height } : IMAGE_DIMENSIONS[src];

  useEffect(() => {
    // Non-priority images fade in after load; catch the cached/already-complete case.
    if (!priority && imgRef.current?.complete) setLoaded(true);
  }, [priority]);

  const eager = priority;

  return (
    <figure className={clsx('m-0 overflow-hidden', !hasExplicitPosition && 'relative', fallbackBg, className)}>
      {!failed ? (
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          width={dims?.width}
          height={dims?.height}
          loading={eager ? 'eager' : 'lazy'}
          fetchPriority={eager ? 'high' : undefined}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          onLoad={eager ? undefined : () => setLoaded(true)}
          className={clsx(
            'h-full w-full object-cover',
            // Priority images must paint with the first frame: no opacity/transition gating.
            // Below-the-fold images fade in lazily once decoded.
            !eager && 'transition-opacity duration-300',
            eager || loaded ? 'opacity-100' : 'opacity-0',
            imgClassName,
          )}
        />
      ) : (
        <div
          aria-label={alt}
          role="img"
          className="flex h-full w-full items-end p-6 text-xs text-salon-blush/80"
        >
          <span>{alt}</span>
        </div>
      )}
      {caption && (
        <figcaption className="mt-2.5 text-xs leading-relaxed text-ink-muted">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}
