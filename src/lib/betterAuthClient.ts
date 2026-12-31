import { createAuthClient } from "better-auth/client";
import { sentinelClient } from "@better-auth/infra/client";

// Injected at build time by vite.config.ts from BETTER_AUTH_IDENTIFY_URL.
// Kept behind `typeof` so server-side/test imports without Vite's define do not
// throw a ReferenceError.
declare const __BETTER_AUTH_IDENTIFY_URL__: string | undefined;

const identifyUrl =
  typeof __BETTER_AUTH_IDENTIFY_URL__ === "string"
    ? __BETTER_AUTH_IDENTIFY_URL__.trim()
    : "";

/**
 * Browser client for the Better Auth endpoint at /api/auth.
 *
 * sentinelClient() sends the visitor fingerprint / identify request id that the
 * server sentinel() plugin uses for security tracking. identifyUrl is the
 * project-scoped ingestion URL from the Better Auth Infrastructure dashboard
 * (BETTER_AUTH_IDENTIFY_URL); without it the SDK falls back to the shared
 * global ingestion endpoint.
 */
export const authClient = createAuthClient({
  baseURL: typeof window !== "undefined" ? window.location.origin : undefined,
  basePath: "/api/auth",
  plugins: [
    sentinelClient({
      ...(identifyUrl ? { identifyUrl } : {}),
      autoSolveChallenge: true,
      // The SDK default is 1s; on slower networks an aborted telemetry call
      // logged a noisy warning. Identity verification must never be affected
      // by this best-effort security telemetry request.
      identifyOptions: { timeout: 3000 },
    }),
  ],
});
