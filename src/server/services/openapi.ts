import { APP_VERSION } from '../version.ts';

export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Tessera Relationship Intelligence API',
      version: APP_VERSION,
      description:
        'Enterprise agentic relationship intelligence and mutual-consent introduction infrastructure by AI Azimara.',
    },
    servers: [{ url: '/api/v1' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Tessera session JWT for API clients, or ephemeral HMAC sandbox token (demo workspace).',
        },
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'tessera_session',
          description: 'HttpOnly browser session cookie issued after password or passkey sign-in.',
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      '/me': { get: { summary: 'Get authenticated actor, profile, organization, and workspace counts' } },
      '/me/mfa/status': { get: { summary: 'TOTP MFA enrollment state for the signed-in actor' } },
      '/me/mfa/enroll': { post: { summary: 'Start TOTP enrollment; returns the base32 secret and otpauth URI exactly once' } },
      '/me/mfa/verify': { post: { summary: 'Confirm pending enrollment code (enables MFA) or re-check the active code' } },
      '/me/mfa/disable': { post: { summary: 'Disable TOTP MFA; requires the active code' } },
      '/me/passkeys/register/options': { post: { summary: 'WebAuthn registration options for the signed-in actor' } },
      '/me/passkeys/register/verify': { post: { summary: 'Verify attestation and store the tenant-scoped passkey credential' } },
      '/auth/passkeys/options': { post: { summary: 'WebAuthn assertion options for passkey sign-in (pre-auth)' } },
      '/auth/passkeys/verify': { post: { summary: 'Verify assertion and mint a Tessera session JWT' } },
      '/home': { get: { summary: 'Operational command center summary and prioritized queues' } },
      '/home/summary': { post: { summary: 'Generate Gemini operational briefing grounded in live item IDs' } },
      '/intents': { get: { summary: 'List standing relationship intents' }, post: { summary: 'Create and validate a new intent' } },
      '/intents/extract': { post: { summary: 'Structure natural-language objective via Gemini Intent Structuring Agent' } },
      '/offers': { get: { summary: 'List relationship offers' }, post: { summary: 'Create an offer' } },
      '/discover': { get: { summary: 'Query authorized candidates across 7 discovery modes' } },
      '/discover/run': { post: { summary: 'Run multi-signal discovery against an active intent' } },
      '/matches': { get: { summary: 'List explainable match candidates' } },
      '/network': { get: { summary: 'Fetch permission-scoped relationship graph nodes and edges' } },
      '/introductions': { get: { summary: 'List introductions (blind-redacted prior to mutual reveal)' }, post: { summary: 'Create anonymized introduction proposal' } },
      '/introductions/{id}/approve': { post: { summary: 'Submit independent version-locked approval; triggers atomic reveal when all required parties agree' } },
      '/introductions/{id}/decline': { post: { summary: 'Decline proposal without disclosing undisclosed identities' } },
      '/introductions/{id}/withdraw': { post: { summary: 'Withdraw consent prior to identity disclosure' } },
      '/introductions/{id}/contact-share': { post: { summary: 'Toggle separate post-reveal direct contact-sharing permission' } },
      '/agents': { get: { summary: 'List 8 specialized agents and autonomy controls (0-3)' } },
      '/a2a/discover': { post: { summary: 'Dispatch signed, replay-protected A2A discovery request' } },
      '/mcp/execute': { post: { summary: 'Execute a policy-gated MCP tool call' } },
      '/integrations': { get: { summary: 'List integration catalog with honest configuration statuses' } },
      '/privacy/overview': { get: { summary: 'Consent ledger, blocks, sessions, and transparency metrics' } },
      '/privacy/export': { get: { summary: 'Export permitted personal workspace records as JSON' } },
      '/org/audit/verify': { post: { summary: 'Verify SHA-256 tamper-evident audit hash chain integrity' } },
      '/org/support': { post: { summary: 'Open a support case (available to all workspace roles)' } },
      '/org/invitations': { get: { summary: 'List workspace invitations (admin)' }, post: { summary: 'Create a one-time invitation link and email it (admin)' } },
      '/invitations/{token}/accept': { post: { summary: 'Accept an invitation issued for the signed-in email address' } },
      '/billing/quote': { post: { summary: 'Calculate a plan quote with seats, add-ons, currency, and promo' } },
      '/billing/checkout/initialize': { post: { summary: 'Initialize Paystack checkout (live or sandbox)' } },
      '/billing/checkout/verify': { post: { summary: 'Verify a Paystack checkout transaction' } },
    },
  };
}
