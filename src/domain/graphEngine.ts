export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  relationshipType?: string;
  strength: number;
  confidence: number;
  verificationStatus: string;
  visibilityScope?: string;
  source?: string;
}

export interface GraphPath {
  nodeIds: string[];
  edgeIds: string[];
  hopCount: number;
  score: number;
  connectorId: string | null;
}

export interface Centrality {
  degree: number;
  weightedDegree: number;
  closeness: number;
  betweenness: number;
  pagerank: number;
}

export interface AdjacencyEntry {
  neighbor: string;
  edge: GraphEdge;
  weight: number;
}

export type WeightedAdjacency = Map<string, AdjacencyEntry[]>;

export interface PathOptions {
  maxHops?: number;
  maxPaths?: number;
}

export interface ConnectorRecommendation {
  personId: string;
  pathsThrough: number;
  totalScore: number;
}

const VERIFICATION_WEIGHT: Record<string, number> = {
  confirmed: 1,
  user_declared: 0.8,
  licensed_third_party: 0.7,
  inferred: 0.5,
  unverified: 0.3,
};

export function verificationWeight(status: string): number {
  return VERIFICATION_WEIGHT[status] ?? 0.5;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

export function edgeConfidence(edge: GraphEdge): number {
  return clamp01(edge.strength * edge.confidence * verificationWeight(edge.verificationStatus));
}

/**
 * Undirected weighted adjacency. Parallel edges collapse to the strongest by
 * confidence, then lexicographically smaller edge id. Self-loops are dropped.
 */
export function buildGraph(edges: GraphEdge[], allowedNodeIds?: Set<string>): WeightedAdjacency {
  const best = new Map<string, { from: string; to: string; edge: GraphEdge; weight: number }>();
  for (const edge of edges) {
    if (!edge.from || !edge.to || edge.from === edge.to) continue;
    if (allowedNodeIds && (!allowedNodeIds.has(edge.from) || !allowedNodeIds.has(edge.to))) continue;
    const pair = edge.from < edge.to ? `${edge.from}::${edge.to}` : `${edge.to}::${edge.from}`;
    const weight = edgeConfidence(edge);
    const existing = best.get(pair);
    if (!existing || weight > existing.weight || (weight === existing.weight && edge.id < existing.edge.id)) {
      best.set(pair, { from: edge.from, to: edge.to, edge, weight });
    }
  }
  const graph: WeightedAdjacency = new Map();
  const ensure = (id: string): AdjacencyEntry[] => {
    let list = graph.get(id);
    if (!list) {
      list = [];
      graph.set(id, list);
    }
    return list;
  };
  for (const entry of best.values()) {
    ensure(entry.from).push({ neighbor: entry.to, edge: entry.edge, weight: entry.weight });
    ensure(entry.to).push({ neighbor: entry.from, edge: entry.edge, weight: entry.weight });
  }
  for (const list of graph.values()) {
    list.sort((a, b) => b.weight - a.weight || a.neighbor.localeCompare(b.neighbor) || a.edge.id.localeCompare(b.edge.id));
  }
  return graph;
}

/**
 * Bounded Dijkstra over (node, hops) states collecting up to maxPaths distinct
 * simple paths. Path score = clamp01(sum(edge weight) - 0.05 * (hops - 1)).
 */
export function bestPaths(
  graph: WeightedAdjacency,
  sourceId: string,
  targetId: string,
  { maxHops = 4, maxPaths = 3 }: PathOptions = {},
): GraphPath[] {
  if (!sourceId || !targetId || sourceId === targetId) return [];
  if (!graph.has(sourceId) || !graph.has(targetId)) return [];

  const found: GraphPath[] = [];
  const seenPaths = new Set<string>();

  const expand = (node: string, visited: Set<string>, nodeIds: string[], edgeIds: string[], weightSum: number): void => {
    const hops = edgeIds.length;
    if (hops > maxHops) return;
    if (node === targetId) {
      const key = `${nodeIds.join('>')}|${edgeIds.join(',')}`;
      if (!seenPaths.has(key)) {
        seenPaths.add(key);
        found.push({
          nodeIds: [...nodeIds],
          edgeIds: [...edgeIds],
          hopCount: hops,
          score: Math.round(clamp01(weightSum - 0.05 * Math.max(0, hops - 1)) * 10000) / 10000,
          connectorId: nodeIds.length >= 3 ? nodeIds[1] ?? null : null,
        });
      }
      return;
    }
    const neighbors = graph.get(node) ?? [];
    for (const entry of neighbors) {
      if (visited.has(entry.neighbor)) continue;
      visited.add(entry.neighbor);
      nodeIds.push(entry.neighbor);
      edgeIds.push(entry.edge.id);
      expand(entry.neighbor, visited, nodeIds, edgeIds, weightSum + entry.weight);
      edgeIds.pop();
      nodeIds.pop();
      visited.delete(entry.neighbor);
    }
  };

  expand(sourceId, new Set([sourceId]), [sourceId], [], 0);

  found.sort(
    (a, b) =>
      b.score - a.score ||
      a.hopCount - b.hopCount ||
      a.nodeIds.join('>').localeCompare(b.nodeIds.join('>')),
  );
  return found.slice(0, Math.max(0, maxPaths));
}

export function computeCentrality(graph: WeightedAdjacency): Map<string, Centrality> {
  const nodes = [...graph.keys()].sort();
  const nodeSet = new Set(nodes);
  const n = nodes.length;
  const result = new Map<string, Centrality>();
  if (n === 0) return result;

  const degree = new Map<string, number>();
  const weightedDegree = new Map<string, number>();
  for (const node of nodes) {
    const list = graph.get(node) ?? [];
    degree.set(node, list.length);
    weightedDegree.set(node, list.reduce((sum, e) => sum + e.weight, 0));
  }

  // PageRank (undirected, power iteration)
  const rank = new Map<string, number>(nodes.map((id) => [id, 1 / n]));
  const damping = 0.85;
  for (let iter = 0; iter < 30; iter += 1) {
    let diff = 0;
    const dangling = [...rank.values()].reduce((sum, r) => sum + r, 0);
    const next = new Map<string, number>();
    for (const node of nodes) {
      const list = graph.get(node) ?? [];
      let incoming = 0;
      for (const entry of list) {
        const neighborList = graph.get(entry.neighbor) ?? [];
        const neighborWeight = neighborList.reduce((sum, e) => sum + e.weight, 0);
        if (neighborWeight > 0) {
          incoming += (rank.get(entry.neighbor) ?? 0) * (entry.weight / neighborWeight);
        }
      }
      const value = (1 - damping) / n + damping * (incoming + dangling / n);
      next.set(node, value);
      diff += Math.abs(value - (rank.get(node) ?? 0));
    }
    for (const [node, value] of next) rank.set(node, value);
    if (diff < 1e-6) break;
  }

  // Betweenness (Brandes, unweighted undirected)
  const betweenness = new Map<string, number>(nodes.map((id) => [id, 0]));
  for (const source of nodes) {
    const stack: string[] = [];
    const predecessors = new Map<string, string[]>(nodes.map((id) => [id, []]));
    const sigma = new Map<string, number>(nodes.map((id) => [id, 0]));
    const dist = new Map<string, number>(nodes.map((id) => [id, -1]));
    sigma.set(source, 1);
    dist.set(source, 0);
    const queue = [source];
    for (let qi = 0; qi < queue.length; qi += 1) {
      const v = queue[qi]!;
      stack.push(v);
      const neighbors = (graph.get(v) ?? []).map((e) => e.neighbor);
      for (const w of neighbors) {
        if (!nodeSet.has(w)) continue;
        if (dist.get(w) === -1) {
          queue.push(w);
          dist.set(w, (dist.get(v) ?? 0) + 1);
        }
        if (dist.get(w) === (dist.get(v) ?? 0) + 1) {
          sigma.set(w, (sigma.get(w) ?? 0) + (sigma.get(v) ?? 0));
          predecessors.get(w)?.push(v);
        }
      }
    }
    const delta = new Map<string, number>(nodes.map((id) => [id, 0]));
    while (stack.length > 0) {
      const w = stack.pop()!;
      for (const v of predecessors.get(w) ?? []) {
        const sw = sigma.get(w) ?? 0;
        const sv = sigma.get(v) ?? 0;
        if (sw > 0) delta.set(v, (delta.get(v) ?? 0) + (sv / sw) * (1 + (delta.get(w) ?? 0)));
      }
      if (w !== source) betweenness.set(w, (betweenness.get(w) ?? 0) + (delta.get(w) ?? 0));
    }
  }
  for (const node of nodes) betweenness.set(node, (betweenness.get(node) ?? 0) / 2);

  // Closeness within 6 hops (BFS per node)
  const closeness = new Map<string, number>();
  for (const source of nodes) {
    const dist = new Map<string, number>([[source, 0]]);
    const queue = [source];
    for (let qi = 0; qi < queue.length; qi += 1) {
      const current = queue[qi]!;
      const d = dist.get(current) ?? 0;
      if (d >= 6) continue;
      for (const entry of graph.get(current) ?? []) {
        if (!dist.has(entry.neighbor)) {
          dist.set(entry.neighbor, d + 1);
          queue.push(entry.neighbor);
        }
      }
    }
    let reachable = 0;
    let total = 0;
    for (const [node, d] of dist) {
      if (node === source || d === 0) continue;
      reachable += 1;
      total += d;
    }
    closeness.set(source, total > 0 ? Math.round((reachable / total) * 10000) / 10000 : 0);
  }

  for (const node of nodes) {
    result.set(node, {
      degree: degree.get(node) ?? 0,
      weightedDegree: Math.round((weightedDegree.get(node) ?? 0) * 10000) / 10000,
      closeness: closeness.get(node) ?? 0,
      betweenness: Math.round((betweenness.get(node) ?? 0) * 10000) / 10000,
      pagerank: Math.round((rank.get(node) ?? 0) * 100000) / 100000,
    });
  }
  return result;
}

export function recommendConnectors(
  graph: WeightedAdjacency,
  sourceId: string,
  targetIds: string[],
  { maxHops = 4, limit = 5 }: PathOptions & { limit?: number } = {},
): ConnectorRecommendation[] {
  const acc = new Map<string, { pathsThrough: number; totalScore: number }>();
  for (const targetId of targetIds) {
    const paths = bestPaths(graph, sourceId, targetId, { maxHops, maxPaths: 3 });
    for (const path of paths) {
      if (path.hopCount < 2) continue;
      for (const nodeId of path.nodeIds.slice(1, -1)) {
        const entry = acc.get(nodeId) ?? { pathsThrough: 0, totalScore: 0 };
        entry.pathsThrough += 1;
        entry.totalScore += path.score;
        acc.set(nodeId, entry);
      }
    }
  }
  return ArrowSort(acc, limit);
}

function ArrowSort(
  acc: Map<string, { pathsThrough: number; totalScore: number }>,
  limit: number,
): ConnectorRecommendation[] {
  return [...acc.entries()]
    .map(([personId, value]) => ({
      personId,
      pathsThrough: value.pathsThrough,
      totalScore: Math.round(value.totalScore * 10000) / 10000,
    }))
    .sort((a, b) => b.totalScore - a.totalScore || b.pathsThrough - a.pathsThrough || a.personId.localeCompare(b.personId))
    .slice(0, Math.max(0, limit));
}
