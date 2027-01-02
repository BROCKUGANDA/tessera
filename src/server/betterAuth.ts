import { and, eq } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { dash, sentinel } from "@better-auth/infra";
import { db, scopeRequestTenant } from "../db/index.ts";
import * as s from "../db/schema.ts";
import { provisionRealUserWorkspace } from "../db/seed.ts";
import { verifyMfaStepUpCode } from "./services/mfaStepUp.ts";
import { isLocked, recordFailure, resetFailures } from "./services/lockout.ts";
import { appendAuditEvent, recordSecurityEvent } from "./services/audit.ts";
import { hashBetterAuthPassword, verifyBetterAuthPassword } from "./services/betterAuthPassword.ts";
import { tryMirrorBetterAuthPasswordToUsers, tryUpgradePasswordAfterBetterAuthSignIn } from "./services/passwordCredentials.ts";
import { protectBetterAuthTokenStorage } from "./services/betterAuthTokenProtection.ts";

const AUTH_BASE_PATH = "/api/auth";

function originOf(raw: string | undefined): string | undefined {
  const value = (raw || "").trim();
  if (!value) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function betterAuthBaseUrl(): string {
  const explicit = originOf(process.env["BETTER_AUTH_URL"]);
  if (explicit) return explicit;
  if (process.env["NODE_ENV"] === "production") {
    return originOf(process.env["APP_URL"]) || "https://tessera.aiazimara.com";
  }
  return `http://localhost:${process.env["PORT"] || "3000"}`;
}

const baseURL = betterAuthBaseUrl();
// Used both to sign cookies and (via HKDF) to encrypt bearer tokens at rest.
const authSecret = process.env["BETTER_AUTH_SECRET"] || process.env["SESSION_SECRET"];

function trustedOrigins(): string[] {
  const origins = new Set<string>();
  const add = (raw: string | undefined) => {
    const origin = originOf(raw);
    if (origin) origins.add(origin);
  };
  add(baseURL);
  add(process.env["BETTER_AUTH_URL"]);
  add(process.env["APP_URL"]);
  for (const entry of (process.env["CORS_ORIGIN"] || "").split(",")) add(entry);
  if (process.env["NODE_ENV"] !== "production") {
    const port = process.env["PORT"] || "3000";
    origins.add(`http://localhost:${port}`);
    origins.add(`http://127.0.0.1:${port}`);
  }
  return [...origins];
}

const authDatabaseSchema = {
  users: s.users,
  better_auth_account: s.betterAuthAccounts,
  better_auth_session: s.betterAuthSessions,
  better_auth_verification: s.betterAuthVerifications,
};

function normalizeSignInEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function signInLockKey(email: string): string {
  return `signin:${email}`;
}

/**
 * Better Auth is the active password/session authority for the React app.
 * Existing Tessera user ids remain authoritative: Better Auth's user model maps
 * to public.users, while credential/session/verification state lives in the
 * dedicated better_auth_* tables added by 20270124_better_auth_core.sql.
 *
 * Tenant/org/role/MFA/passkey/SAML tables stay app-owned. The session hook below
 * enforces the same account-status, verified-email, active-membership and TOTP
 * step-up gates as the legacy /api/public/auth/sign-in route before Better Auth
 * is allowed to create a session.
 */
export const auth = betterAuth({
  appName: "Tessera",
  baseURL,
  basePath: AUTH_BASE_PATH,
  secret: authSecret,
  trustedOrigins: trustedOrigins(),
  // The app-level auth.ba limiter in front of /api/auth replaces Better Auth's
  // built-in limiter: that one is per-process memory (2x budget across replicas,
  // windows reset on rolling deploys) and disabled outside production. With the
  // app limiter in front it would only double-charge the same requests.
  rateLimit: { enabled: false },
  advanced: {
    // Explicit Secure cookie flag in production; local HTTP development keeps
    // non-Secure cookies so sign-in still works without TLS termination.
    useSecureCookies: process.env["NODE_ENV"] === "production",
    database: {
      // Join related auth rows (e.g. session -> user) in one query. Requires
      // the Drizzle relations exported from src/db/schema.ts.
      joins: true,
    },
    ipAddress: {
      // Production is fronted by Cloudflare -> Render. Cloudflare overwrites
      // CF-Connecting-IP with the real client address. X-Forwarded-For is never
      // trusted: it is client-controlled and would let callers rotate or
      // impersonate rate-limit buckets. IPv6 keys collapse to /64 so privacy
      // addresses cannot mint fresh buckets per interface address.
      ipAddressHeaders: ["cf-connecting-ip"],
      ipv6Subnet: 64,
    },
  },
  // Bearer tokens (session token, OAuth access/refresh/id tokens) are encrypted
  // at rest by the adapter wrapper; cookies and Better Auth keep seeing raw
  // values. See services/betterAuthTokenProtection.ts for the design.
  database: protectBetterAuthTokenStorage(
    drizzleAdapter(db, {
      provider: "pg",
      schema: authDatabaseSchema,
      usePlural: false,
      transaction: true,
    }),
    { secret: authSecret },
  ),
  user: {
    modelName: "users",
    fields: {
      name: "displayName",
    },
  },
  session: {
    modelName: "better_auth_session",
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
    cookieCache: { enabled: false },
  },
  account: {
    modelName: "better_auth_account",
  },
  verification: {
    modelName: "better_auth_verification",
    // If Better Auth verification flows are ever enabled, store only SHA-256
    // hashes of identifiers (the raw reset / verification token lives there).
    storeIdentifier: "hashed",
  },
  emailAndPassword: {
    enabled: true,
    // Sign-up stays on the enumeration-safe /api/public/auth/sign-up flow,
    // which provisions the workspace, role, trial, profile and emails.
    disableSignUp: true,
    autoSignIn: false,
    requireEmailVerification: true,
    minPasswordLength: 8,
    maxPasswordLength: 200,
    revokeSessionsOnPasswordReset: true,
    password: {
      hash: (password) => hashBetterAuthPassword(password),
      verify: ({ hash, password }) => verifyBetterAuthPassword(password, hash),
    },
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session, context) => {
          try {
            const [userRow] = await db.select().from(s.users).where(eq(s.users.id, String(session.userId))).limit(1);
            if (!userRow) {
              throw new APIError("UNAUTHORIZED", {
                message: "Invalid email address or password.",
                code: "INVALID_EMAIL_OR_PASSWORD",
              });
            }
            if (userRow.status !== "active") {
              throw new APIError("UNAUTHORIZED", {
                message: "Invalid email address or password.",
                code: "INVALID_EMAIL_OR_PASSWORD",
              });
            }
            if (!userRow.emailVerified) {
              throw new APIError("FORBIDDEN", {
                message: "Verify your email before signing in. Check your inbox for the verification link.",
                code: "EMAIL_NOT_VERIFIED",
              });
            }

            let orgId = userRow.activeOrganizationId;
            if (!orgId) {
              await scopeRequestTenant(`org_${userRow.id}`);
              // Re-provisioning a missing personal workspace reuses the stored
              // membership roleKey of org_<userId> when present so the account's
              // signup role is never silently dropped to member; a stored
              // platform_admin membership never re-provisions as platform_admin.
              const [personal] = await db
                .select({ roleKey: s.organizationMembers.roleKey })
                .from(s.organizationMembers)
                .where(
                  and(
                    eq(s.organizationMembers.organizationId, `org_${userRow.id}`),
                    eq(s.organizationMembers.userId, userRow.id),
                  ),
                )
                .limit(1);
              const stored = String(personal?.roleKey ?? "");
              const workspaceRole =
                stored === "org_admin" || stored === "relationship_manager" || stored === "member" ? stored : "member";
              orgId = await provisionRealUserWorkspace(userRow.id, userRow.email, userRow.displayName, workspaceRole as "org_admin" | "member" | "relationship_manager");
              await db
                .update(s.users)
                .set({ activeOrganizationId: orgId, updatedAt: new Date() })
                .where(eq(s.users.id, userRow.id));
            } else {
              await scopeRequestTenant(orgId);
            }

            const isPlatformAdmin = userRow.platformRole === "platform_admin";
            const [membership] = await db
              .select()
              .from(s.organizationMembers)
              .where(
                and(
                  eq(s.organizationMembers.organizationId, orgId),
                  eq(s.organizationMembers.userId, userRow.id),
                ),
              )
              .limit(1);
            if ((!membership || membership.status !== "active") && !isPlatformAdmin) {
              await appendAuditEvent({
                organizationId: orgId,
                actorUserId: userRow.id,
                actorLabel: String(userRow.displayName ?? "Unknown").slice(0, 120) || "Unknown",
                action: "auth.password_login_failed",
                resourceType: "user",
                resourceId: userRow.id,
                outcome: "denied",
                summary: membership
                  ? "Password sign-in denied: workspace membership is not active."
                  : "Password sign-in denied: account is no longer a member of the workspace.",
              }).catch(() => undefined);
              throw new APIError("FORBIDDEN", {
                message: membership
                  ? "Your membership in this workspace is not active. Contact your workspace administrator."
                  : "Your account is no longer a member of this workspace.",
                code: "MEMBERSHIP_INACTIVE",
              });
            }

            if (userRow.mfaEnabled) {
              const code = context?.getHeader("x-mfa-code") || undefined;
              const outcome = await verifyMfaStepUpCode(userRow.id, userRow.mfaSecret, code);
              if (!outcome.ok) {
                await appendAuditEvent({
                  organizationId: orgId,
                  actorUserId: userRow.id,
                  actorLabel: String(userRow.displayName ?? "Unknown").slice(0, 120) || "Unknown",
                  action: "auth.password_login_failed",
                  resourceType: "user",
                  resourceId: userRow.id,
                  outcome: "denied",
                  summary: "Password sign-in denied: MFA step-up code missing or invalid.",
                }).catch(() => undefined);
                throw new APIError("UNAUTHORIZED", {
                  message: outcome.reason || "Authenticator code required.",
                  code: outcome.reason === "Authenticator code required." ? "MFA_REQUIRED" : "INVALID_MFA_CODE",
                });
              }
            }

            await resetFailures(signInLockKey(userRow.email.toLowerCase())).catch(() => undefined);
            await appendAuditEvent({
              organizationId: orgId,
              actorUserId: userRow.id,
              actorLabel: String(userRow.displayName ?? "Unknown").slice(0, 120) || "Unknown",
              action: "auth.password_login",
              resourceType: "user",
              resourceId: userRow.id,
              outcome: "allowed",
              summary: "Signed in with email and password.",
            }).catch(() => undefined);
          } catch (error) {
            if (error instanceof APIError) throw error;
            console.error("Better Auth session gate failed:", error instanceof Error ? error.message : "unknown error");
            throw new APIError("INTERNAL_SERVER_ERROR", {
              message: "Unable to sign in right now.",
            });
          }
        },
      },
    },
    // Password lines only: mirror credential create/update writes (change-password,
    // set-password, reset-password) into users.password_hash/salt so both stores
    // never drift. Best-effort; never fails the credential write itself.
    account: {
      create: {
        after: (account) => tryMirrorBetterAuthPasswordToUsers(account),
      },
      update: {
        after: (account) => tryMirrorBetterAuthPasswordToUsers(account),
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/sign-in/email") return;
      const email = normalizeSignInEmail((ctx.body as { email?: unknown } | undefined)?.email);
      if (!email) return;
      try {
        if (await isLocked(signInLockKey(email))) {
          await recordSecurityEvent({
            organizationId: null,
            severity: "low",
            eventType: "auth.password_login_locked",
            summary: "Sign-in blocked: temporary lockout active for this account.",
            isDemo: false,
          }).catch(() => undefined);
          throw new APIError("UNAUTHORIZED", {
            message: "Invalid email address or password.",
            code: "ACCOUNT_LOCKED",
          });
        }
      } catch (error) {
        if (error instanceof APIError) throw error;
        // If the lockout store is unavailable, let the credential check run; the
        // sign-in will fail closed on the same database outage anyway.
        console.error("Better Auth lockout pre-check failed:", error instanceof Error ? error.message : "unknown error");
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/sign-in/email") return;
      const email = normalizeSignInEmail((ctx.body as { email?: unknown } | undefined)?.email);
      if (!email) return;
      const returned = ctx.context.returned;
      if (returned instanceof APIError) {
        const code = (returned.body as { code?: string } | undefined)?.code;
        if (code === "INVALID_EMAIL_OR_PASSWORD") {
          try {
            await recordFailure(signInLockKey(email));
          } catch (error) {
            console.error("Better Auth failure accounting failed:", error instanceof Error ? error.message : "unknown error");
          }
        }
      } else {
        // Password lines only: after a successful password sign-in, transparently
        // upgrade a legacy scrypt-v1 credential to the current scrypt-v2 profile
        // in both stores. Best-effort; never fails the login.
        const password = (ctx.body as { password?: unknown } | undefined)?.password;
        if (typeof password === "string" && password.length > 0) {
          await tryUpgradePasswordAfterBetterAuthSignIn(email, password);
        }
      }
    }),
  },
  plugins: [
    dash({
      apiKey: process.env["BETTER_AUTH_API_KEY"],
    }),
    sentinel({
      apiKey: process.env["BETTER_AUTH_API_KEY"],
    }),
  ],
});
