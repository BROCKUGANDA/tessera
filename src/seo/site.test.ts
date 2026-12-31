import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_ROUTES, getSeoDocument, getSitemapXml, injectAppHtml, injectSeoIntoHtml, isPublicSsrRoute, renderSeoHead } from './site.ts';

test('home SEO includes canonical, social image, structured data and FAQ answers', () => {
  const seo = getSeoDocument('/');
  assert.equal(seo.canonical, 'https://tessera.aiazimara.com/');
  assert.equal(seo.ogImage, 'https://tessera.aiazimara.com/og-image.png');
  assert.ok(seo.robots.startsWith('index, follow'));
  const types = seo.jsonLd.map((entry) => (entry as { '@type': string })['@type']);
  assert.ok(types.includes('Organization'));
  assert.ok(types.includes('WebSite'));
  assert.ok(types.includes('SoftwareApplication'));
  assert.ok(types.includes('FAQPage'));
  assert.ok(seo.jsonLd.some((entry) => JSON.stringify(entry).includes('founder@aiazimara.com')));
});

test('private workspace and auth routes are noindex with no canonical', () => {
  for (const path of ['/app/home', '/org/billing', '/platform/tenants', '/auth/sign-in', '/unknown-page']) {
    const seo = getSeoDocument(path);
    assert.equal(seo.robots, 'noindex, nofollow, noarchive', path);
    assert.equal(seo.canonical, null, path);
    assert.equal(seo.jsonLd.length, 0, path);
  }
});

test('renderSeoHead emits route-specific tags and safely embeds JSON-LD', () => {
  const head = renderSeoHead('/pricing');
  assert.ok(head.includes('<title>Pricing &amp; Editions'));
  assert.ok(head.includes('rel="canonical" href="https://tessera.aiazimara.com/pricing"'));
  assert.ok(head.includes('application/ld+json'));
  assert.ok(!head.includes('</script><script>'));
  const privateHead = renderSeoHead('/app/home');
  assert.ok(privateHead.includes('noindex, nofollow, noarchive'));
});

test('injectSeoIntoHtml replaces the SEO marker block with the requested route head', () => {
  const template = '<html><head><!--seo:start--><title>Default</title><!--seo:end--></head><body></body></html>';
  const rendered = injectSeoIntoHtml(template, '/contact');
  assert.ok(rendered.includes('Contact Tessera'));
  assert.ok(rendered.includes('founder@aiazimara.com'));
  assert.ok(!rendered.includes('<title>Default</title>'));
  assert.equal((rendered.match(/<!--seo:start-->/g) || []).length, 1);
});

test('isPublicSsrRoute allows public marketing routes and excludes auth/app/org/checkout routes', () => {
  for (const path of ['/', '/pricing', '/about', '/product/']) {
    assert.equal(isPublicSsrRoute(path), true, path);
  }
  for (const path of ['/auth/sign-in', '/app/home', '/org/overview', '/platform/tenants', '/checkout', '/unknown']) {
    assert.equal(isPublicSsrRoute(path), false, path);
  }
});

test('injectAppHtml fills only an empty root and keeps dollar sequences literal', () => {
  const template = '<html><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>';
  const rendered = injectAppHtml(template, '<main>$& $1 $$</main>');
  assert.equal(rendered, '<html><body><div id="root"><main>$& $1 $$</main></div><script type="module" src="/assets/app.js"></script></body></html>');
  assert.equal(injectAppHtml(template, ''), template);
  const existing = '<html><body><div id="root"><p>client</p></div></body></html>';
  assert.equal(injectAppHtml(existing, '<p>server</p>'), existing);
});

test('sitemap lists every public route and no private route', () => {
  const xml = getSitemapXml('2026-12-22');
  for (const path of Object.keys(PUBLIC_ROUTES)) {
    const loc = `https://tessera.aiazimara.com${path === '/' ? '/' : path}`;
    assert.ok(xml.includes(`<loc>${loc}</loc>`), path);
  }
  assert.ok(!xml.includes('/app/'));
  assert.ok(!xml.includes('/auth/'));
  assert.ok(!xml.includes('/org/'));
});
