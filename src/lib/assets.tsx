import { useState } from 'react';
import clsx from 'clsx';

export const ASSETS = {
  heroSalon: '/src/assets/images/hero_private_salon_1797639366803.webp',
  twoDoors: '/src/assets/images/editorial_two_doors_1797639367329.jpg',
  brassToken: '/src/assets/images/editorial_brass_token_1797639368373.jpg',
  atriumLight: '/src/assets/images/editorial_atrium_light_1797639369133.jpg',
  referenceEssay: '/assets/aistudio/162978_c31f80ab.jpg',
} as const;

interface EditorialImageProps {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  caption?: string;
  priority?: boolean;
  tone?: 'aubergine' | 'wine' | 'parchment';
}

export function EditorialImage({
  src,
  alt,
  className,
  imgClassName,
  caption,
  priority = false,
  tone = 'aubergine',
}: EditorialImageProps) {
  const [failed, setFailed] = useState(false);

  const fallbackBg =
    tone === 'parchment'
      ? 'bg-gradient-to-br from-[#EAE0D5] via-[#DFD1C3] to-[#CBB8A6]'
      : tone === 'wine'
        ? 'salon-wine-sheet'
        : 'salon-grain';

  const hasExplicitPosition = /\b(absolute|fixed|sticky)\b/.test(className ?? '');

  return (
    <figure className={clsx('m-0 overflow-hidden', !hasExplicitPosition && 'relative', fallbackBg, className)}>
      {!failed ? (
        <img
          src={src}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          decoding={priority ? 'sync' : 'async'}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={clsx('h-full w-full object-cover', imgClassName)}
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
