# Cloudflare DNS Configuration for tessera.aiazimara.com

## Overview
Tessera is hosted on Render (https://tessera.onrender.com). Custom domain `tessera.aiazimara.com` is
assigned in the Render dashboard and pointed to via Cloudflare DNS.

## Cloudflare DNS records
| Type | Name | Content | Proxy | TTL |
|---|---|---|---|---|
| CNAME | @ | tessera.onrender.com | Proxied (orange) | Auto |
| CNAME | www | tessera.onrender.com | Proxied (orange) | Auto |
| TXT | @ | v=spf1 include:_spf.google.com ~all | DNS only | Auto |

## Steps
1. Add `tessera.aiazimara.com` as a custom domain in the Render dashboard (Settings → Custom Domains).
2. Render provides a verification CNAME; add it in Cloudflare.
3. In Cloudflare DNS, add the CNAME records above.
4. Enable "Always Use HTTPS" and "Automatic HTTPS Rewrites" in Cloudflare SSL/TLS.
5. Set SSL/TLS mode to "Full (strict)".
6. Enable HSTS (max-age 6 months, include subdomains, preload).

## Render custom domain
- Render dashboard → Service → Settings → Custom Domains → Add `tessera.aiazimara.com` and `www.tessera.aiazimara.com`.
- Render provisions a Let's Encrypt certificate automatically.

## SEO
- `index.html` includes OG + Twitter card meta tags with image (`/og-image.svg`).
- Canonical URL: https://tessera.aiazimara.com
- Sitemap: /sitemap.xml (to be generated)
- robots.txt: /robots.txt (to be added)