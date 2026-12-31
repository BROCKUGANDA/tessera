import { createAuthClient } from "better-auth/client";
import { sentinelClient } from "@better-auth/infra/client";

/**
 * Browser client for the Better Auth endpoint at /api/auth.
 *
 * Kept separate from the current custom AuthProvider in src/lib/auth.tsx,
 * which still drives Tessera application sign-in. Import this client only
 * after the Better Auth server handler and database adapter are mounted.
 */
export const authClient = createAuthClient({
  baseURL: typeof window !== "undefined" ? window.location.origin : undefined,
  basePath: "/api/auth",
  plugins: [sentinelClient()],
});
