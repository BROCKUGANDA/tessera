export interface IntentDraft {
  title: string;
  description: string;
  category: string;
  desiredRelationship: string;
  industries: string[];
  geographies: string[];
  desiredOutcome: string;
  exclusions: string[];
  autonomyLevel: number;
  expiresAt?: string | null;
}

export interface IntentValidationReport {
  valid: boolean;
  missingFields: string[];
  conflicts: string[];
  warnings: string[];
  canTriggerExternalProposals: boolean;
}

export function validateIntentDraft(
  draft: IntentDraft,
  now: Date = new Date(),
): IntentValidationReport {
  const missingFields: string[] = [];
  const conflicts: string[] = [];
  const warnings: string[] = [];

  if (!draft.title || draft.title.trim().length < 4) {
    missingFields.push('Objective title (at least 4 characters)');
  }
  if (!draft.description || draft.description.trim().length < 12) {
    missingFields.push('Description (at least 12 characters)');
  }
  if (!draft.category || !draft.category.trim()) {
    missingFields.push('Objective category');
  }
  if (!draft.desiredRelationship || !draft.desiredRelationship.trim()) {
    missingFields.push('Desired relationship');
  }
  if (!draft.desiredOutcome || draft.desiredOutcome.trim().length < 5) {
    missingFields.push('Desired outcome');
  }

  const industries = draft.industries.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const geographies = draft.geographies.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const rawExclusions = draft.exclusions.map((s) => s.trim()).filter(Boolean);

  for (const rawEx of rawExclusions) {
    const ex = rawEx.toLowerCase();
    if (industries.some((ind) => ind === ex || ind.includes(ex) || ex.includes(ind))) {
      conflicts.push(`Target industry conflicts with exclusion "${rawEx}".`);
    }
    if (geographies.some((geo) => geo === ex || geo.includes(ex) || ex.includes(geo))) {
      conflicts.push(`Target geography conflicts with exclusion "${rawEx}".`);
    }
  }

  if (draft.autonomyLevel > 3 || draft.autonomyLevel < 0) {
    conflicts.push('Agent autonomy must be strictly between Level 0 and Level 3.');
  }

  if (draft.expiresAt) {
    const exp = new Date(draft.expiresAt);
    if (Number.isNaN(exp.getTime())) {
      conflicts.push('Expiration date is invalid.');
    } else if (exp.getTime() <= now.getTime()) {
      conflicts.push('Expiration date must be in the future.');
    }
  } else {
    warnings.push('No expiration date set; review bi-weekly to avoid stale matches.');
  }

  if (industries.length === 0) {
    warnings.push('Adding at least one preferred industry sharpens discovery precision.');
  }
  if (geographies.length === 0) {
    warnings.push('No geography specified; matches will default to all regions.');
  }

  const valid = missingFields.length === 0 && conflicts.length === 0;
  const canTriggerExternalProposals = valid && industries.length > 0;

  return {
    valid,
    missingFields,
    conflicts,
    warnings,
    canTriggerExternalProposals,
  };
}
