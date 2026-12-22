import { z } from 'zod';

export const CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION = '2026-12-22-v1';
export const CONTACT_IMPORT_AUTHORITY_ATTESTATION_TEXT =
  'I confirm I am authorized to submit this contact data for professional relationship management in this workspace and have limited it to information needed for that purpose. This confirmation does not establish a contact’s consent or constitute legal approval.';

const authorityAttestationSchema = z
  .object({
    accepted: z.literal(true),
    version: z.literal(CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION),
  })
  .strict();

export const contactImportRequestSchema = z.object({
  format: z.enum(['csv', 'vcard']).default('csv'),
  content: z.string().min(5).max(260_000),
  visibilityScope: z.enum(['private_agent', 'approved_network', 'never_match']).default('private_agent'),
  dryRun: z.boolean().default(true),
  authorityAttestation: authorityAttestationSchema,
});