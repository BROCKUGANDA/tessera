# Auth0 integration for Tessera

Tessera is a React/Vite application served by Express, not a Next.js application. Authentication uses Auth0's official `express-openid-connect` SDK for server-side sessions; the Next.js `Auth0Client` and `proxy.js` quickstart files do not apply here.

## Install

The project dependency is `express-openid-connect` (`^2.20.0`):

```sh
npm install express-openid-connect@^2.20.0
```

The Express server loads `.env.local` first, then falls back to `.env`, before initializing server modules. It mounts the SDK before API routes. The SDK provides the callback and logout handlers, and a custom `/auth/login` route forwards the signup hint and a validated local return path. The app's API client uses same-origin requests with cookies; the browser never receives the client secret or session secret.

## Auth0 application settings

For production at `https://tessera.aiazimara.com`, configure these exact values in the Auth0 application's **Allowed Callback URLs** and **Allowed Logout URLs**:

- Callback: `https://tessera.aiazimara.com/auth/callback`
- Logout: `https://tessera.aiazimara.com/`

The application type should be **Regular Web Application**, and the token endpoint authentication method should be **`client_secret_post`**. The configured callback and logout origins must match `APP_BASE_URL` exactly. Do not use `https://tessera.aiazimara.com:80`; HTTPS on port 80 is not the normal production origin and the server rejects that production configuration.

For local development, the server listens on port `3000` by default. If you use `http://localhost:3000`, add `http://localhost:3000/auth/callback` and `http://localhost:3000/` to the Auth0 application's allowed callback and logout URLs, and set `APP_BASE_URL` to that local origin for the development process. Restore the production value when deploying.

## Server-only environment

Create or update `.env.local` in the project root. `.env*` is gitignored. Use newly rotated credentials; values pasted into chat have been exposed and must not be reused.

```dotenv
APP_BASE_URL=https://tessera.aiazimara.com
AUTH0_DOMAIN=dev-2bbavvb80d7g1gpq.us.auth0.com
AUTH0_CLIENT_ID=OjCdY835ydOKsJTJsz58XwEzRgaI4kE1
AUTH0_CLIENT_SECRET=<newly rotated client secret>
AUTH0_SECRET=<64-character random session secret>
```

Generate a fresh session secret with `openssl rand -hex 32` (or `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`). Keep both secrets server-side: do not prefix them with `VITE_`, place them in browser code, or commit them. The server validates the configuration on startup and returns a clear error if it is partially configured; if Auth0 is not configured at all, `/auth/login` responds with `503`.

## Login and session behavior

- Sign-in uses `/auth/login`; signup uses `/auth/login?screen_hint=signup`.
- Auth0 handles `/auth/callback` and `/auth/logout`. The app requests the current server session from `/api/v1/me` after page load.
- Login return paths are restricted to local app paths to prevent open redirects.
- Normal users must have an active Tessera account and workspace membership. Auth0 identities are stored in a separate issuer/subject namespace; existing Firebase or WorkOS accounts are not automatically linked or migrated by matching email.
- Sandbox bearer tokens and API keys remain separate from normal Auth0 cookie sessions.

## Run and verify

```sh
npm run dev
```

Open `http://localhost:3000/auth/login?screen_hint=signup&returnTo=%2Fapp%2Fhome` for a local signup after configuring the local Auth0 URLs. After returning from Auth0, confirm that the app loads the user profile and that logging out clears the server-side session.

Before deploying, ensure the production environment has the new secrets, the production `APP_BASE_URL` matches the Auth0 callback/logout URLs, and the app is served over HTTPS.
