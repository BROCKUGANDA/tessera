import type { ZodIssue } from 'zod';

/**
 * Friendly validation wording for public/API endpoints: zod's default messages
 * ("Too small: expected string to have >=2 characters", "Invalid input:
 * expected string, received undefined") are operator-facing, so raw defaults
 * are translated per field; schemas that already carry friendly messages pass
 * through untouched.
 */
const RAW_PATTERNS = [/^too small/i, /^too big/i, /^invalid input/i, /^required$/i, /^unrecognized/i, /^invalid enum/i, /^invalid email/i, /^invalid string/i, /^invalid date/i, /^invalid format/i];

const FIELD_LABELS: Record<string, string> = {
  fullName: 'Full name',
  email: 'Email address',
  password: 'Password',
  subject: 'Subject',
  description: 'Description',
  message: 'Message',
  organizationName: 'Organization name',
  roleTitle: 'Role title',
  audience: 'Audience',
  requestType: 'Request type',
  legalName: 'Legal name',
  billingEmail: 'Billing email',
  addressLine: 'Address',
  city: 'City',
  country: 'Country',
  taxId: 'Tax ID',
};

function fieldLabel(path: string): string | null {
  if (!path) return null;
  const key = path.split('.')[0];
  return FIELD_LABELS[key] ?? null;
}

function friendlyFor(issue: ZodIssue): string | null {
  const path = issue.path.join('.');
  const label = fieldLabel(path) ?? (path ? path.split('.').pop() : null) ?? 'value';
  const pretty = label
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());
  switch (issue.code as string) {
    case 'too_small': {
      const min = (issue as { minimum?: number }).minimum;
      return typeof min === 'number' ? `${pretty} must be at least ${min} characters.` : `${pretty} is too short.`;
    }
    case 'too_big': {
      const max = (issue as { maximum?: number }).maximum;
      return typeof max === 'number' ? `${pretty} must be at most ${max} characters.` : `${pretty} is too long.`;
    }
    case 'invalid_type': {
      const received = (issue as { received?: string }).received;
      if (received === 'undefined') return `${pretty} is required.`;
      const expected = (issue as { expected?: string }).expected;
      return expected ? `${pretty} must be a valid ${expected}.` : `${pretty} is invalid.`;
    }
    case 'invalid_enum_value':
      return `${pretty} has an invalid value.`;
    case 'invalid_string': {
      const validation = (issue as { validation?: string }).validation;
      if (validation === 'email') return `${pretty} must be a valid email address.`;
      return `${pretty} is invalid.`;
    }
    case 'unrecognized_keys':
      return `${pretty} contains unrecognized fields.`;
    default:
      return null;
  }
}

export function firstFieldMessage(error: { issues?: ZodIssue[] }, fallback: string): string {
  const issue = error?.issues?.[0];
  if (!issue) return fallback;
  const message = issue.message ?? '';
  if (!RAW_PATTERNS.some((p) => p.test(message))) return message;
  return friendlyFor(issue) ?? fallback;
}
