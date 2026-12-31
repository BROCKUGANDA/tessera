import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PUBLIC_ROUTES,
  getHomeFaqs,
  getSeoDocument,
  getSitemapXml,
  injectAppHtml,
  injectSeoIntoHtml,
  isPublicSsrRoute,
  renderSeoHead,
  type SeoPricingPlan,
} from './site.ts';
import { BILLING_PLANS } from '../domain/billingAndTools.ts';
import { PLAN_USAGE_LIMITS } from '../domain/entitlements.ts';

test('home SEO includes canonical, social image, structured data and FAQ answers', () => {
  const seo = getSeoDocument('/');
  assert.equal(seo.canonical, 'https://tessera.aiazimara.com/');
  assert.equal(seo.ogImage, 'https://tessera.aiazimara.com/og-image.png');
  assert.ok(seo.robots.startsWith('index, follow'));
  const types = seo.jsonLd.map((entry) => (entry as { '@type': string })['@type']);
  assert.ok(types.includes('Organization'));
  assert.ok(types.includes('WebSite'));
  assert.ok(types.includes('WebPage'));
  assert.ok(types.includes('SoftwareApplication'));
  assert.ok(types.includes('FAQPage'));
  assert.ok(seo.jsonLd.some((entry) => JSON.stringify(entry).includes('founder@aiazimara.com')));
});

test('FAQPage structured data matches the visible homepage FAQ copy exactly', () => {
  const seo = getSeoDocument('/');
  const faqPage = seo.jsonLd.find((entry) => (entry as { '@type': string })['@type'] === 'FAQPage') as {
    mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>;
  };
  assert.ok(faqPage, 'home page must emit FAQPage JSON-LD');
  assert.deepEqual(
    faqPage.mainEntity.map((item) => ({ q: item.name, a: item.acceptedAnswer.text })),
    getHomeFaqs(),
  );
});

test('structured offers contain numeric prices and omit the custom-quote Enterprise tier', () => {
  type Offer = { name: string; price: unknown };
  const home = getSeoDocument('/');
  const software = home.jsonLd.find((entry) => (entry as { '@type': string })['@type'] === 'SoftwareApplication') as {
    offers: Offer[];
  };
  const pricing = getSeoDocument('/pricing');
  const product = pricing.jsonLd.find((entry) => (entry as { '@type': string })['@type'] === 'Product') as {
    offers: Offer[];
  };
  for (const offers of [software.offers, product.offers]) {
    assert.equal(offers.length, 4);
    for (const offer of offers) {
      assert.equal(typeof offer.price, 'number', `${offer.name} price must be numeric`);
      assert.ok(!/enterprise/i.test(offer.name), 'Enterprise is custom-quote only and omitted from Offer.price');
    }
    assert.deepEqual(
      offers.map((offer) => offer.price).sort((a, b) => Number(a) - Number(b)),
      [0, 95, 490, 1400],
    );
  }
});

test('structured offers describe the enforced allowances, never stale or Enterprise-only limits', () => {
  type Offer = { name: string; description: string };
  const pricing = getSeoDocument('/pricing');
  const product = pricing.jsonLd.find((entry) => (entry as { '@type': string })['@type'] === 'Product') as {
    offers: Offer[];
  };
  const home = getSeoDocument('/');
  const software = home.jsonLd.find((entry) => (entry as { '@type': string })['@type'] === 'SoftwareApplication') as {
    offers: Offer[];
  };
  for (const offers of [product.offers, software.offers]) {
    const byPlan = new Map(
      offers.map((offer) => [offer.name.replace(/ plan$/, '').split(' — ')[0], offer.description]),
    );
    const expect = (planKey: keyof typeof BILLING_PLANS, fragment: string) => {
      const description = byPlan.get(BILLING_PLANS[planKey].name) ?? '';
      assert.ok(description.includes(fragment), `${planKey} offer description must include "${fragment}": ${description}`);
    };

    expect('free', '1 seat');
    expect('free', '1 active standing intention');
    expect('free', '0 active agents');
    expect('free', '10 discovery runs/month');
    expect('free', '2 mutual introductions/month');
    expect('free', '0 A2A requests');
    expect('free', '10 AI tasks/month');
    expect('free', '30-day audit retention');

    expect('professional', '1 active agent');
    expect('professional', '5 active standing intentions');
    expect('professional', '50 discovery runs/month');
    expect('professional', '10 mutual introductions/month');
    expect('professional', '100 AI tasks/month');
    expect('professional', '90-day audit retention');
    expect('professional', '0 A2A requests');

    expect('team', '15 seats');
    expect('team', '5 active agents');
    expect('team', '40 active standing intentions');
    expect('team', '250 discovery runs/month');
    expect('team', '50 mutual introductions/month');
    expect('team', '250 A2A requests/month');
    expect('team', '500 AI tasks/month');
    expect('team', '365-day audit retention');
    expect('team', 'shared org graph and CSV/vCard import');
    expect('team', 'API keys and signed webhooks');
    expect('team', 'allowlisted A2A gateway');

    expect('network', '50 seats');
    expect('network', '25 active agents');
    expect('network', '150 active standing intentions');
    expect('network', '1,000 discovery runs/month');
    expect('network', '200 mutual introductions/month');
    expect('network', '1,000 A2A requests/month');
    expect('network', '2,000 AI tasks/month');
    expect('network', '730-day audit retention');
    expect('network', 'OIDC SSO readiness');
    expect('network', 'compliance readiness workbench');
    expect('network', 'curated salons, referrals and endorsements');

    for (const offer of offers) {
      assert.ok(!/enterprise/i.test(offer.name), 'Enterprise stays out of numeric Offer.price');
      assert.ok(!offer.description.includes('unlimited'), `${offer.name} should not inherit Enterprise unlimited limits`);
      assert.ok(!/dedicated a2a/i.test(offer.description), 'marketing-only dedicated A2A review is not an enforced entitlement');
    }
  }
});

test('structured offers follow live catalog entitlements when provided', () => {
  const livePlans: SeoPricingPlan[] = [
    {
      ...BILLING_PLANS.team,
      key: 'team',
      entitlements: [
        {
          key: 'discovery_runs',
          label: 'Discovery runs',
          value: '333 / month',
          category: 'discovery',
          kind: 'limit',
          featureKey: 'discovery_runs',
          included: true,
          limit: 333,
          unlimited: false,
          shared: false,
          unit: 'runs/month',
        },
      ],
    },
  ];
  const seo = getSeoDocument('/pricing', livePlans);
  const product = seo.jsonLd.find((entry) => (entry as { '@type': string })['@type'] === 'Product') as {
    offers: Array<{ description: string }>;
  };
  assert.equal(product.offers.length, 1);
  assert.ok(product.offers[0].description.includes('333 discovery runs/month'));
  assert.ok(!product.offers[0].description.includes('250 discovery runs/month'));
});

test('homepage cost FAQ states the enforced allowances for every tier', () => {
  const answer = getHomeFaqs().find((item) => item.q === 'How much does Tessera cost?')?.a ?? '';
  assert.ok(answer.includes('Free is $0'));
  assert.ok(answer.includes('10 discovery runs/month'));
  assert.ok(answer.includes('2 mutual introductions/month'));
  assert.ok(answer.includes('50 discovery runs/month'));
  assert.ok(answer.includes('Business is $490/month'));
  assert.ok(answer.includes('250 A2A requests/month'));
  assert.ok(answer.includes('Network is $1,400/month'));
  assert.ok(answer.includes('1,000 discovery runs/month'));
  assert.ok(answer.includes('Enterprise is custom-quote only'));
  assert.ok(answer.includes('SAML 2.0 + SCIM 2.0 provisioning'));
  assert.ok(answer.includes('Annual billing saves 20%'));
  assert.ok(answer.includes('no paid introduction priority') || answer.includes('never sells introduction priority'));
  // The published numbers are tied to the static enforcement constants.
  assert.ok(answer.includes(`${PLAN_USAGE_LIMITS.team.discovery_runs.toLocaleString('en-US')} discovery runs/month`));
  assert.ok(answer.includes(`${PLAN_USAGE_LIMITS.network.ai_tasks.toLocaleString('en-US')} AI tasks/month`));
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
  assert.ok(head.includes('rel="alternate" hreflang="en"'));
  assert.ok(head.includes('rel="alternate" hreflang="x-default"'));
  assert.ok(head.includes('property="og:image:type" content="image/png"'));
  assert.ok(head.includes('property="og:image:secure_url"'));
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

test('checked-in sitemap stays in sync with the public route registry', () => {
  const xml = readFileSync(new URL('../../public/sitemap.xml', import.meta.url), 'utf8');
  for (const path of Object.keys(PUBLIC_ROUTES)) {
    const loc = `https://tessera.aiazimara.com${path === '/' ? '/' : path}`;
    assert.ok(xml.includes(`<loc>${loc}</loc>`), `public/sitemap.xml is missing ${path}`);
  }
  assert.ok(!xml.includes('/app/'));
  assert.ok(!xml.includes('/auth/'));
  assert.ok(!xml.includes('/platform/'));
});

test('every declared AI/search crawler group blocks private workspace, auth, API and checkout routes', () => {
  const robots = readFileSync(new URL('../../public/robots.txt', import.meta.url), 'utf8');
  const blocks = robots.split(/\r?\n\r?\n/);
  const privateRules = [
    'Disallow: /app/',
    'Disallow: /org/',
    'Disallow: /platform/',
    'Disallow: /dashboard',
    'Disallow: /api/',
    'Disallow: /auth/',
    'Disallow: /checkout',
  ];
  const crawlers = [
    'Googlebot', 'Bingbot', 'DuckDuckBot', 'Applebot', 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User',
    'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'PerplexityBot', 'Perplexity-User',
    'Google-Extended', 'Applebot-Extended', 'CCBot', 'Amazonbot', 'Meta-ExternalAgent',
    'cohere-ai', 'DuckAssistBot', 'YouBot', 'MistralAI-User', 'Ai2Bot', 'Timpibot', 'Omgilibot', 'Bytespider',
  ];
  for (const crawler of crawlers) {
    const block = blocks.find((candidate) => new RegExp(`^User-agent: ${crawler}\\s*$`, 'm').test(candidate));
    assert.ok(block, `robots.txt has no group for ${crawler}`);
    for (const rule of privateRules) {
      assert.ok(block.includes(rule), `${crawler} group is missing "${rule}"`);
    }
  }
  assert.ok(robots.includes('Sitemap: https://tessera.aiazimara.com/sitemap.xml'));
  assert.ok(robots.includes('llms.txt'));
});

test('web manifest exposes install metadata, icons, screenshots and shortcuts', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../public/site.webmanifest', import.meta.url), 'utf8')) as {
    start_url: string;
    prefer_related_applications: boolean;
    icons: Array<{ sizes: string; src: string }>;
    screenshots: Array<{ src: string; sizes: string; form_factor: string }>;
    shortcuts: Array<{ url: string }>;
  };
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.prefer_related_applications, false);
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512'));
  assert.ok(manifest.screenshots.some((shot) => shot.src === '/og-image.png' && shot.form_factor === 'wide'));
  assert.ok(manifest.shortcuts.some((shortcut) => shortcut.url === '/pricing'));
});

test('public llms.txt carries current pricing nomenclature and crawl boundaries', () => {
  const llms = readFileSync(new URL('../../public/llms.txt', import.meta.url), 'utf8');
  assert.ok(llms.includes('Free — $0'));
  assert.ok(llms.includes('Pro — $95/month'));
  assert.ok(llms.includes('Business — $490/month'));
  assert.ok(llms.includes('Network — $1,400/month'));
  assert.ok(llms.includes('Enterprise — custom quote only'));
  assert.ok(!llms.includes('Team — $490'));
  assert.ok(!llms.includes('$4,200/month'));
  assert.ok(llms.includes('Every plan includes mutual-consent rooms'));
  assert.ok(llms.includes('no paid introduction priority'));
  assert.ok(llms.includes('10 discovery runs/month'));
  assert.ok(llms.includes('250 A2A requests/month'));
  assert.ok(llms.includes('2,000 AI tasks/month'));
  assert.ok(llms.includes('5,000 discovery runs/month'));
  assert.ok(llms.includes('SAML 2.0 + SCIM 2.0 provisioning'));
  assert.ok(llms.includes('DPA support'));
  assert.ok(llms.includes('A2A Relay Pack $180/month'));
  assert.ok(llms.includes('7-Year Extended Audit Archive $240/month'));
  assert.ok(!llms.includes('dedicated A2A trust review'));
  assert.ok(llms.includes('A2A requests/month') || llms.includes('A2A request allowances'));
  assert.ok(llms.includes('/dashboard'));
  assert.ok(llms.includes('/checkout'));
});
