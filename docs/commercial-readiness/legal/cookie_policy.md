# Tessera Cookie Policy

**Last updated:** 2026-12-31  
**Applies to:** `https://tessera.aiazimara.com` and Tessera workspace routes.

> **Implementation note.** This policy describes the cookies and browser storage used by the current Tessera codebase. It requires qualified legal review before being relied on as a jurisdiction-specific compliance document. Tessera does not currently use advertising or analytics cookies. If those technologies are introduced, this policy and the consent controls will be updated before deployment.

## 1. Overview

Tessera uses a small set of first-party cookies and browser storage to keep you signed in, remember interface preferences, prevent duplicate referral clicks, and remember that you have dismissed the cookie notice.

We do **not** currently use:

- Advertising or retargeting cookies;
- Third-party analytics or session-replay scripts;
- Cross-site tracking pixels;
- Data broker or contact-resale cookies.

## 2. Cookies and browser storage currently used

| Name | Type | Category | Purpose | Duration |
|---|---|---|---|---|
| `refc_<referral-id>` | First-party cookie | Functional / strictly necessary for referral attribution | Prevents the same browser from counting the same referral link more than once. Set only when a referral link is opened. `SameSite=Lax`; `Path=/`. | 24 hours |
| `tessera_session` | First-party cookie | Strictly necessary | Authenticates the workspace session. Set on successful password, passkey, or SAML SSO sign-in; `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` in production. Refreshed on administrator surfaces; cleared on sign-out. | 7 days |
| `tessera_csrf` | First-party cookie | Strictly necessary | Double-submit CSRF token read by the SPA and sent as `X-CSRF-Token` on authenticated mutations. `SameSite=Lax`, `Path=/`, and `Secure` in production; not `HttpOnly` by design. Cleared on sign-out. | 7 days |
| `tessera_workbench_theme` | Browser `localStorage` | Functional | Remembers light/dark interface preference. | Until cleared by the user or browser |
| `tessera_cookie_notice_v1` | Browser `localStorage` | Functional | Remembers that the cookie notice was acknowledged so it is not shown repeatedly. | Until cleared by the user or browser |

`localStorage` is a browser storage mechanism, not a cookie, but is listed here because it performs a similar state function and is part of the same transparency disclosure. Browser authentication is cookie-backed; the auth token is not stored in `sessionStorage`.

## 3. Why each item is used

- **Authentication:** `tessera_session` is required to keep an authenticated workspace session working. Without it, private workspace routes cannot authenticate.
- **CSRF protection:** `tessera_csrf` lets the browser echo a per-session token in `X-CSRF-Token` on state-changing requests. The server also accepts a same-origin `Origin`/`Referer` check.
- **Referral attribution:** `refc_<referral-id>` avoids double-counting a referral click from the same browser. It does not contain personal profile data.
- **Interface preference:** `tessera_workbench_theme` avoids resetting the user’s selected theme on every page load.
- **Notice acknowledgement:** `tessera_cookie_notice_v1` prevents the cookie notice from interrupting every visit after it has been acknowledged.

## 4. Third parties and infrastructure

- **Payment provider:** Paystack checkout and webhook flows are server-side/provider-hosted where applicable. Tessera stores provider references and billing metadata; it does not store raw card data.
- **Email delivery and infrastructure:** Tessera uses infrastructure and email providers to deliver transactional messages and host the service. Those providers may process request metadata (such as IP address and user agent) for security, deliverability, and operational purposes under their own terms.
- **No advertising networks** receive Tessera cookie data through the application.

## 5. Managing cookies and browser storage

You can clear or block cookies and site storage through your browser settings. Blocking the `tessera_session` cookie will prevent sign-in and authenticated workspace use. Clearing `tessera_csrf` only requires a fresh cookie to be issued on the next authenticated response. Clearing `tessera_workbench_theme` or `tessera_cookie_notice_v1` only resets interface preferences or the notice acknowledgement.

To withdraw consent for a referral-attribution cookie, clear cookies for `tessera.aiazimara.com` in your browser. Referral links continue to work; only duplicate-click counting is affected.

## 6. Changes to this policy

If Tessera introduces analytics, marketing tags, or other non-essential cookies, this policy will be updated and, where required, consent will be requested before those technologies are set.

## 7. Contact

Questions about this policy or a privacy request:

**Email:** `founder@aiazimara.com`  
**Subject:** `Tessera privacy request`
