import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { Maximize2, Table2, ZoomIn, ZoomOut } from 'lucide-react';
import type { NetworkEdge, NetworkNode } from '../../lib/types';
import { formatProvenance, getInitials } from '../../lib/format';
import { Button, MetaLine } from '../ui';

interface RelationshipOrbitProps {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
  selectedId: string | null;
  onSelect: (node: NetworkNode) => void;
  highlightedPathIds?: string[];
  modeLabel: string;
}

interface PositionedNode extends NetworkNode {
  x: number;
  y: number;
}

export function RelationshipOrbit({
  nodes,
  edges,
  selectedId,
  onSelect,
  highlightedPathIds = [],
  modeLabel,
}: RelationshipOrbitProps) {
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState<'orbit' | 'table'>('orbit');
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const width = 820;
  const height = 520;
  const cx = width / 2;
  const cy = height / 2;

  const positioned = useMemo<PositionedNode[]>(() => {
    const byHop = new Map<number, NetworkNode[]>();
    for (const n of nodes) {
      const h = n.isSelf ? 0 : Math.min(3, Math.max(1, n.hop));
      byHop.set(h, [...(byHop.get(h) ?? []), n]);
    }
    const radii: Record<number, { rx: number; ry: number }> = {
      0: { rx: 0, ry: 0 },
      1: { rx: 145, ry: 112 },
      2: { rx: 265, ry: 184 },
      3: { rx: 358, ry: 224 },
    };

    const result: PositionedNode[] = [];
    for (const [hop, list] of byHop.entries()) {
      const r = radii[hop] ?? radii[3];
      const offsetAngle = hop === 1 ? -Math.PI / 2 : hop === 2 ? -Math.PI / 2 + 0.35 : -Math.PI / 2 - 0.25;
      list.forEach((node, i) => {
        if (hop === 0) {
          result.push({ ...node, x: cx, y: cy });
        } else {
          const angle = offsetAngle + (i / Math.max(1, list.length)) * Math.PI * 2;
          result.push({
            ...node,
            x: cx + Math.cos(angle) * r.rx,
            y: cy + Math.sin(angle) * r.ry,
          });
        }
      });
    }
    return result;
  }, [nodes, cx, cy]);

  const posMap = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned]);
  const pathSet = useMemo(() => new Set(highlightedPathIds), [highlightedPathIds]);
  const hoveredNode = hoveredId ? posMap.get(hoveredId) : null;

  const isPathEdge = (a: string, b: string) => {
    for (let i = 0; i < highlightedPathIds.length - 1; i += 1) {
      if (
        (highlightedPathIds[i] === a && highlightedPathIds[i + 1] === b) ||
        (highlightedPathIds[i] === b && highlightedPathIds[i + 1] === a)
      ) {
        return true;
      }
    }
    return false;
  };

  return (
    <div className="overflow-hidden rounded-[6px] border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-ink">{modeLabel}</p>
          <MetaLine items={[`${nodes.length} authorized nodes`, `${edges.length} connections`, 'Solid = confirmed · Dashed = inferred']} />
        </div>
        <div className="flex items-center gap-1.5">
          {view === 'orbit' && (
            <>
              <Button size="sm" variant="ghost" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))}>
                <ZoomOut className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" variant="ghost" aria-label="Reset zoom" onClick={() => setZoom(1)}>
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" variant="ghost" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(1.45, Number((z + 0.15).toFixed(2))))}>
                <ZoomIn className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setView((v) => (v === 'orbit' ? 'table' : 'orbit'))}
          >
            <Table2 className="h-3.5 w-3.5" />
            <span>{view === 'orbit' ? 'Table view' : 'Orbit map'}</span>
          </Button>
        </div>
      </div>

      {view === 'table' ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-muted/60 text-xs text-ink-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Organization</th>
                <th className="px-4 py-2.5 font-medium">Sector</th>
                <th className="px-4 py-2.5 font-medium">Distance</th>
                <th className="px-4 py-2.5 font-medium">Provenance</th>
                <th className="px-4 py-2.5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {nodes.map((n) => (
                <tr key={n.id} className={clsx('hover:bg-surface-muted/40', selectedId === n.id && 'bg-warm-soft/60')}>
                  <td className="px-4 py-3 font-medium text-ink">
                    {n.label}
                    <div className="text-xs font-normal text-ink-muted">{n.title}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">{n.company || '—'}</td>
                  <td className="px-4 py-3 text-xs text-ink-secondary">{n.industry}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-ink-muted">
                    {n.isSelf ? 'Origin' : `${n.hop}-hop`}
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-muted">{formatProvenance(n.verificationStatus)}</td>
                  <td className="px-4 py-3 text-right">
                    <Button size="sm" variant="ghost" onClick={() => onSelect(n)}>
                      Inspect
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative h-[460px] w-full overflow-auto bg-[#FBF7F2] dark:bg-[#190F15] sm:h-[520px]">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="graphics-document"
            aria-label={`Interactive relationship orbit map with ${nodes.length} nodes and ${edges.length} connections`}
            className="mx-auto h-full w-full min-w-[680px] select-none transition-transform duration-200"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
          >
            {/* Concentric quiet orbit rings */}
            {[
              { rx: 145, ry: 112, label: '1st degree' },
              { rx: 265, ry: 184, label: '2nd degree' },
              { rx: 358, ry: 224, label: 'Extended / federated' },
            ].map((ring) => (
              <g key={ring.label}>
                <ellipse
                  cx={cx}
                  cy={cy}
                  rx={ring.rx}
                  ry={ring.ry}
                  fill="none"
                  stroke="currentColor"
                  className="text-line-strong/55"
                  strokeWidth={1}
                  strokeDasharray="3 5"
                />
                <text
                  x={cx}
                  y={cy + ring.ry - 6}
                  textAnchor="middle"
                  className="fill-ink-muted text-[9px] uppercase tracking-[0.12em]"
                >
                  {ring.label}
                </text>
              </g>
            ))}

            {/* Edges */}
            {edges.map((e) => {
              const s = posMap.get(e.source);
              const t = posMap.get(e.target);
              if (!s || !t) return null;
              const onPath = isPathEdge(e.source, e.target);
              const touchesSelected = selectedId && (e.source === selectedId || e.target === selectedId);
              const inferred = e.verificationStatus === 'inferred' || e.verificationStatus === 'unverified';
              return (
                <line
                  key={e.id}
                  x1={s.x}
                  y1={s.y}
                  x2={t.x}
                  y2={t.y}
                  stroke={onPath ? '#C69B73' : touchesSelected ? '#5F3B49' : 'currentColor'}
                  className={!onPath && !touchesSelected ? 'text-line-strong/80' : undefined}
                  strokeWidth={onPath ? 2.5 : touchesSelected ? 1.8 : 1.1}
                  strokeDasharray={inferred ? '4 4' : undefined}
                  opacity={selectedId && !touchesSelected && !onPath ? 0.35 : 0.9}
                />
              );
            })}

            {/* Nodes */}
            {positioned.map((n) => {
              const selected = selectedId === n.id;
              const onPath = pathSet.has(n.id);
              const r = n.isSelf ? 24 : n.hop === 1 ? 18 : 15;
              const fill = n.isSelf
                ? '#25161F'
                : n.nodeKind !== 'person'
                  ? '#8E623B'
                  : n.isFederated
                    ? '#5F3B49'
                    : '#4B303B';
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x}, ${n.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${n.label}, ${n.title || n.industry}, ${n.isSelf ? 'origin' : `${n.hop} hop away`}`}
                  onClick={() => onSelect(n)}
                  onMouseEnter={() => setHoveredId(n.id)}
                  onMouseLeave={() => setHoveredId((prev) => (prev === n.id ? null : prev))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelect(n);
                    }
                  }}
                  className="cursor-pointer orbit-node"
                >
                  <circle r={r + 7} fill="none" strokeWidth={2} className="node-focus-ring" />
                  {(selected || onPath) && (
                    <circle
                      r={r + 5}
                      fill="none"
                      stroke="#C69B73"
                      strokeWidth={2}
                    />
                  )}
                  <circle
                    r={r}
                    fill={fill}
                    stroke={selected ? '#DDC09A' : '#F7F1EA'}
                    strokeWidth={1.5}
                  />
                  <text
                    textAnchor="middle"
                    dy="0.35em"
                    className="fill-[#F7F1EA] font-mono text-[10px] font-medium pointer-events-none"
                  >
                    {n.isSelf ? 'YOU' : getInitials(n.label)}
                  </text>
                  <text
                    textAnchor="middle"
                    y={r + 14}
                    className="fill-ink text-[10.5px] font-medium pointer-events-none"
                  >
                    {n.label.length > 18 ? `${n.label.slice(0, 17)}…` : n.label}
                  </text>
                </g>
              );
            })}
          </svg>

          {hoveredNode && (
            <div className="pointer-events-none absolute bottom-3 left-3 max-w-xs rounded-[5px] border border-line bg-surface/95 px-3.5 py-2.5 text-xs shadow-md backdrop-blur-xs">
              <p className="font-semibold text-ink">{hoveredNode.label}</p>
              <p className="text-ink-muted">
                {[hoveredNode.title, hoveredNode.company].filter(Boolean).join(' · ') || hoveredNode.industry}
              </p>
              <p className="mt-1 font-mono text-[10px] text-warm">
                {hoveredNode.isSelf ? 'Origin node' : `${hoveredNode.hop}-hop`} · {formatProvenance(hoveredNode.verificationStatus)}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
