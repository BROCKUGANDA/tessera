export type DiscoveryMode =
  | 'intent'
  | 'relationship'
  | 'internal_network'
  | 'federated'
  | 'event_ecosystem'
  | 'serendipity'
  | 'offer_reciprocal';

export interface ModeCandidate {
  id: string;
  linkedUserId?: string | null;
  isFederated: boolean;
  nodeKind: string;
  directNeighbor: boolean;
  hasWarmPath: boolean;
}

export interface ModeContext {
  eventRsvpUserIds: Set<string>;
}

export function modeAllows(mode: DiscoveryMode, candidate: ModeCandidate, ctx: ModeContext): boolean {
  switch (mode) {
    case 'intent':
      return true;
    case 'relationship':
      return !candidate.directNeighbor && candidate.hasWarmPath;
    case 'internal_network':
      return candidate.directNeighbor || !candidate.isFederated;
    case 'federated':
      return candidate.isFederated;
    case 'event_ecosystem':
      return (
        candidate.nodeKind === 'event' ||
        candidate.nodeKind === 'community' ||
        Boolean(candidate.linkedUserId && ctx.eventRsvpUserIds.has(candidate.linkedUserId))
      );
    case 'serendipity':
      return true;
    case 'offer_reciprocal':
      return true;
    default:
      return false;
  }
}
