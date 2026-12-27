import type { ZodIssue } from 'zod';

/**
 * Friendly validation wording for public/API endpoints: zod's default messages
 * ("Too small: expected string to have >=2 characters", "Invalid input:
 * expected string, received undefined") are operator-facing, so raw defaults
 * are translated per field; schemas that already carry friendly messages pass
 * through untouched.
 */
const RAW_PATTERNS = [/^too small/i, /^too big/i, /^invalid input/i, /^required$/i, /^unrecognized/i, /^invalid enum/i, /^invalid email/i, /^invalid string/i, /^invalid date/i, /^invalid format/i, /^invalid option/i, /^invalid value/i, /^invalid uuid/i, /^invalid url/i];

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

function prettyLabel(path: string, fallbackKey?: string): string {
  const label = fieldLabel(path) ?? (path ? path.split('.').pop() : null) ?? fallbackKey ?? 'value';
  const pretty = label
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());
  return pretty;
}

/** zod v4 drops `received` from invalid_type issues; it survives in the message. */
function receivedFrom(issue: ZodIssue): string | undefined {
  const direct = (issue as { received?: unknown }).received;
  if (typeof direct === 'string') return direct;
  const match = /received (\w+)$/.exec(issue.message ?? '');
  return match ? match[1] : undefined;
}

function friendlyFor(issue: ZodIssue): string | null {
  const path = issue.path.join('.');
  const code = issue.code as string;
  const label = prettyLabel(path, code === 'unrecognized_keys' ? ((issue as { keys?: string[] }).keys?.[0] ?? 'payload') : undefined);
  switch (code) {
    case 'too_small': {
      const min = (issue as { minimum?: number }).minimum;
      return typeof min === 'number' ? `${label} must be at least ${min} characters.` : `${label} is too short.`;
    }
    case 'too_big': {
      const max = (issue as { maximum?: number }).maximum;
      return typeof max === 'number' ? `${label} must be at most ${max} characters.` : `${label} is too long.`;
    }
    case 'invalid_type': {
      const received = receivedFrom(issue);
      if (received === 'undefined') return `${label} is required.`;
      const expected = (issue as { expected?: string }).expected;
      return expected ? `${label} must be a valid ${expected}.` : `${label} is invalid.`;
    }
    case 'invalid_enum_value':
    case 'invalid_value':
      return `${label} has an invalid value.`;
    case 'invalid_string':
    case 'invalid_format': {
      const validation = (issue as { format?: string }).format ?? (issue as { validation?: string }).validation;
      if (validation === 'email') return `${label} must be a valid email address.`;
      if (validation === 'url') return `${label} must be a valid URL.`;
      if (validation === 'uuid') return `${label} must be a valid UUID.`;
      return `${label} is invalid.`;
    }
    case 'unrecognized_keys':
      return `${label} contains unrecognized fields.`;
    case 'invalid_union':
      return `${label} is invalid.`;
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
