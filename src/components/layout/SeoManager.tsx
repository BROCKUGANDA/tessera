import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { getSeoDocument, SITE_NAME } from '../../seo/site';

function setMeta(selector: string, attrs: Record<string, string>): void {
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement('meta');
    document.head.appendChild(el);
  }
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
}

function setLink(rel: string, href: string | null): void {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!href) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', rel);
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

/** Keeps title, social metadata, canonical URL and JSON-LD in sync on SPA navigation. */
export function SeoManager() {
  const { pathname } = useLocation();

  useEffect(() => {
    const seo = getSeoDocument(pathname);
    document.title = seo.title;

    setMeta('meta[name="description"]', { name: 'description', content: seo.description });
    if (seo.keywords) setMeta('meta[name="keywords"]', { name: 'keywords', content: seo.keywords });
    else document.head.querySelector('meta[name="keywords"]')?.remove();
    setMeta('meta[name="robots"]', { name: 'robots', content: seo.robots });
    setMeta('meta[name="author"]', { name: 'author', content: 'AI Azimara' });
    setLink('canonical', seo.canonical);

    setMeta('meta[property="og:site_name"]', { property: 'og:site_name', content: SITE_NAME });
    setMeta('meta[property="og:type"]', { property: 'og:type', content: seo.ogType });
    setMeta('meta[property="og:title"]', { property: 'og:title', content: seo.title });
    setMeta('meta[property="og:description"]', { property: 'og:description', content: seo.description });
    setMeta('meta[property="og:image"]', { property: 'og:image', content: seo.ogImage });
    if (seo.canonical) setMeta('meta[property="og:url"]', { property: 'og:url', content: seo.canonical });
    else document.head.querySelector('meta[property="og:url"]')?.remove();

    setMeta('meta[name="twitter:card"]', { name: 'twitter:card', content: 'summary_large_image' });
    setMeta('meta[name="twitter:title"]', { name: 'twitter:title', content: seo.title });
    setMeta('meta[name="twitter:description"]', { name: 'twitter:description', content: seo.description });
    setMeta('meta[name="twitter:image"]', { name: 'twitter:image', content: seo.ogImage });

    document.head.querySelectorAll('script.tessera-jsonld').forEach((node) => node.remove());
    for (const block of seo.jsonLd) {
      const script = document.createElement('script');
      script.type = 'application/ld+json';
      script.className = 'tessera-jsonld';
      script.textContent = JSON.stringify(block);
      document.head.appendChild(script);
    }
  }, [pathname]);

  return null;
}
