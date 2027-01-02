export interface PageQuery {
  limit: number;
  offset: number;
}

export interface PageMeta extends PageQuery {
  total: number;
  truncated: boolean;
}

export type ParsePageResult = ({ ok: true } & PageQuery) | { ok: false; error: string };

function parseNumber(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parsePageQuery(
  raw: unknown,
  options: { defaultLimit?: number; maxLimit?: number } = {},
): ParsePageResult {
  const defaultLimit = options.defaultLimit ?? 50;
  const maxLimit = options.maxLimit ?? 200;
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawLimit = parseNumber(source['limit']);
  const rawOffset = parseNumber(source['offset']);
  if (rawLimit === null || rawOffset === null) {
    return { ok: false, error: 'Invalid pagination parameters.' };
  }
  const limit = rawLimit === undefined ? defaultLimit : Math.floor(rawLimit);
  const offset = rawOffset === undefined ? 0 : Math.floor(rawOffset);
  if (limit < 1 || offset < 0 || offset > 1_000_000) {
    return { ok: false, error: 'Invalid pagination parameters.' };
  }
  return { ok: true, limit: Math.min(maxLimit, limit), offset };
}

export function pageMeta(total: number, limit: number, offset: number, count: number): PageMeta {
  return {
    limit,
    offset,
    total,
    truncated: offset + count < total,
  };
}
