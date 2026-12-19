# Cloudflare DNS Configuration for aiazimara.com

## Overview
Tessera is hosted on Render (https://tessera.onrender.com). Custom domain `aiazimara.com` is
assigned in the Render dashboard and pointed to via Cloudflare DNS.

## Cloudflare DNS records (final)
| Type | Name | Content | Proxy | TTL | Purpose |
|---|---|---|---|---|---|
| CNAME | @ | aiazimara.pages.dev | Proxied (orange) | Auto | AI Azimara marketing site (Cloudflare Pages) |
| CNAME | tessera | tessera-h0n9.onrender.com | DNS only (grey) | Auto | Tessera app (Render) — DNS-only to avoid Cloudflare Error 1000 |
| MX | @ | mx2.privateemail.com (priority 10) | DNS only | Auto | Email |
| TXT | @ | v=spf1 include:_spf.google.com ~all | DNS only | Auto | SPF |

## Steps
1. Add `aiazimara.com` as a custom domain in the Render dashboard (Settings → Custom Domains).
2. Render provides a verification CNAME; add it in Cloudflare.
3. In Cloudflare DNS, add the CNAME records above.
4. Enable "Always Use HTTPS" and "Automatic HTTPS Rewrites" in Cloudflare SSL/TLS.
5. Set SSL/TLS mode to "Full (strict)".
6. Enable HSTS (max-age 6 months, include subdomains, preload).

## Render custom domain
- Render dashboard → Service → Settings → Custom Domains → Add `aiazimara.com` and `www.aiazimara.com`.
- Render provisions a Let's Encrypt certificate automatically.

## SEO
- `index.html` includes OG + Twitter card meta tags with image (`/og-image.svg`).
- Canonical URL: https://aiazimara.com
- Sitemap: /sitemap.xml (to be generated)
- robots.txt: /robots.txt (to be added)