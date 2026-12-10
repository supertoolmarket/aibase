import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { ModuleGraph, ModuleGraphNode, ModuleScope, ModuleScopeStyle } from './contracts';
import type { ModuleGraphPanelProps, SupportedLocale } from './types';
import { getDictionary } from './i18n';
import './style.css';

const DEFAULT_SCOPE_STYLES: Record<string, ModuleScopeStyle> = {
  app: {
    bg: 'rgba(37,99,235,0.10)',
    fg: '#1d4ed8',
    border: 'rgba(37,99,235,0.35)',
    labelKey: 'scopeApp',
  },
  engine: {
    bg: 'rgba(16,185,129,0.12)',
    fg: '#047857',
    border: 'rgba(16,185,129,0.35)',
    labelKey: 'scopeEngine',
  },
  framework: {
    bg: 'rgba(100,116,139,0.12)',
    fg: '#475569',
    border: 'rgba(100,116,139,0.35)',
    labelKey: 'scopeFramework',
  },
};

function computeLevels(names: string[], deps: Map<string, string[]>): Map<string, number> {
  const level = new Map<string, number>();
  for (const n of names) level.set(n, 0);

  const inbound = new Map<string, number>();
  for (const n of names) inbound.set(n, 0);
  for (const [, list] of deps) {
    for (const to of list) {
      inbound.set(to, (inbound.get(to) ?? 0) + 1);
    }
  }
  const roots = names.filter((n) => (inbound.get(n) ?? 0) === 0);

  const queue = roots.length ? [...roots] : [...names];
  for (const r of queue) level.set(r, 0);

  for (let pass = 0; pass < names.length; pass += 1) {
    let changed = false;
    for (const from of names) {
      for (const to of deps.get(from) ?? []) {
        const next = (level.get(from) ?? 0) + 1;
        if ((level.get(to) ?? 0) < next && next < names.length) {
          level.set(to, next);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return level;
}

export const ModuleGraphPanel: React.FC<ModuleGraphPanelProps> = ({
  data: controlledData,
  loadGraph,
  locale = 'zh',
  customScopes,
  title,
  description,
  onError,
  renderError,
  headerExtra,
  className,
  style,
}) => {
  const dict = useMemo(() => getDictionary(locale), [locale]);
  const [internalData, setInternalData] = useState<ModuleGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [keyword, setKeyword] = useState('');
  const [selectedScope, setSelectedScope] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [view, setView] = useState<'graph' | 'table'>('graph');

  const activeData = controlledData ?? internalData;

  const refresh = useCallback(
    async (silent = false) => {
      if (!loadGraph) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await loadGraph();
        setInternalData(res);
      } catch (err) {
        setError(err);
        if (onError) onError(err);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [loadGraph, onError],
  );

  useEffect(() => {
    if (!controlledData && loadGraph) {
      void refresh();
    }
  }, [controlledData, loadGraph, refresh]);

  const scopeStyles = useMemo(() => {
    const merged: Record<string, ModuleScopeStyle> = { ...DEFAULT_SCOPE_STYLES };
    if (customScopes) {
      for (const [key, val] of Object.entries(customScopes)) {
        merged[key] = {
          bg: val.bg || 'rgba(100,116,139,0.12)',
          fg: val.fg || '#475569',
          border: val.border || 'rgba(100,116,139,0.35)',
          label: val.label,
          labelKey: val.labelKey,
        };
      }
    }
    return merged;
  }, [customScopes]);

  const getScopeLabel = useCallback(
    (scopeName: string) => {
      const config = scopeStyles[scopeName];
      if (config?.label) return config.label;
      if (config?.labelKey && config.labelKey in dict) {
        return (dict as any)[config.labelKey];
      }
      return scopeName;
    },
    [scopeStyles, dict],
  );

  const nodes = useMemo(() => activeData?.nodes ?? [], [activeData]);

  // Aggregate scope counts
  const availableScopes = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes) set.add(n.scope);
    return ['all', ...Array.from(set)];
  }, [nodes]);

  const scopeCounts = useMemo(() => {
    const counts: Record<string, number> = { all: nodes.length };
    for (const n of nodes) {
      counts[n.scope] = (counts[n.scope] ?? 0) + 1;
    }
    return counts;
  }, [nodes]);

  // Filtered nodes
  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return nodes.filter((n) => {
      if (selectedScope !== 'all' && n.scope !== selectedScope) return false;
      if (!kw) return true;
      return (
        n.name.toLowerCase().includes(kw) ||
        n.sources.some((s) => s.toLowerCase().includes(kw)) ||
        n.controllers.some((c) => c.toLowerCase().includes(kw)) ||
        n.providers.some((p) => p.toLowerCase().includes(kw))
      );
    });
  }, [nodes, keyword, selectedScope]);

  const visibleIds = useMemo(() => new Set(visible.map((n) => n.id)), [visible]);
  const visibleNameSet = useMemo(() => new Set(visible.map((n) => n.name)), [visible]);

  // Adjacency maps
  const adjacency = useMemo(() => {
    const out = new Map<string, string[]>();
    const inbound = new Map<string, string[]>();
    for (const e of activeData?.edges ?? []) {
      out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
      inbound.set(e.to, [...(inbound.get(e.to) ?? []), e.from]);
    }
    return { out, inbound };
  }, [activeData]);

  const visibleEdges = useMemo(
    () => (activeData?.edges ?? []).filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to)),
    [activeData, visibleIds],
  );

  // SVG Hierarchical layout calculation
  const layout = useMemo(() => {
    const deps = new Map<string, string[]>();
    for (const n of visible) {
      deps.set(n.id, (adjacency.out.get(n.id) ?? []).filter((id) => visibleIds.has(id)));
    }
    const ids = visible.map((n) => n.id);
    const level = computeLevels(ids, deps);
    const NODE_W = 172;
    const NODE_H = 34;
    const GAP_X = 16;
    const GAP_Y = 62;

    const rows = new Map<number, string[]>();
    for (const id of ids) {
      const lv = level.get(id) ?? 0;
      rows.set(lv, [...(rows.get(lv) ?? []), id]);
    }
    const maxRow = Math.max(0, ...[...rows.values()].map((r) => r.length));
    const width = Math.max(520, maxRow * (NODE_W + GAP_X) + GAP_X);
    const height = (Math.max(...[...rows.keys()], 0) + 1) * (NODE_H + GAP_Y - 30) + 40;

    const pos = new Map<string, { x: number; y: number }>();
    for (const [lv, rowIds] of rows) {
      const rowWidth = rowIds.length * (NODE_W + GAP_X) - GAP_X;
      const startX = (width - rowWidth) / 2;
      rowIds.sort().forEach((id, i) => {
        pos.set(id, { x: startX + i * (NODE_W + GAP_X), y: 20 + lv * (NODE_H + GAP_Y) });
      });
    }
    return { pos, width, height, nodeW: NODE_W, nodeH: NODE_H };
  }, [visible, visibleIds, adjacency]);

  const selectedNode = useMemo(() => nodes.find((n) => n.id === selectedId) ?? null, [nodes, selectedId]);
  const focus = hoveredId ?? selectedId;
  const focusIn = useMemo(() => new Set(focus ? adjacency.out.get(focus) ?? [] : []), [focus, adjacency]);
  const focusOut = useMemo(() => new Set(focus ? adjacency.inbound.get(focus) ?? [] : []), [focus, adjacency]);

  const fmtTime = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
  };

  return (
    <div className={`nmg-root ${className || ''}`} style={style}>
      {/* Header */}
      <div className="nmg-header">
        <div>
          <h1 className="nmg-title">{title ?? dict.title}</h1>
          <p className="nmg-desc">{description ?? dict.desc}</p>
        </div>
        <div className="nmg-header-actions">
          {activeData ? (
            <span className="nmg-time">
              {dict.generatedAt} {fmtTime(activeData.generatedAt)}
            </span>
          ) : null}
          {headerExtra}
          {loadGraph ? (
            <button className="nmg-btn" onClick={() => void refresh()} disabled={loading}>
              <span className={loading ? 'nmg-spinner' : ''}>↻</span>
              <span>{dict.refresh}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Error state */}
      {error ? (
        <div className="nmg-card" style={{ borderColor: '#ef4444', backgroundColor: 'rgba(239,68,68,0.06)' }}>
          <div className="nmg-metric-content">
            {renderError ? (
              renderError(error, () => void refresh())
            ) : (
              <div style={{ color: '#dc2626', fontSize: 13 }}>
                <strong>{dict.loadError}: </strong>
                {error instanceof Error ? error.message : String(error)}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Metrics Row */}
      <div className="nmg-metrics-grid">
        <div className="nmg-card">
          <div className="nmg-metric-content">
            <div className="nmg-metric-label">📦 {dict.metricModules}</div>
            <div className="nmg-metric-value">{activeData ? activeData.summary.modules : '—'}</div>
          </div>
        </div>
        <div className="nmg-card">
          <div className="nmg-metric-content">
            <div className="nmg-metric-label">➔ {dict.metricEdges}</div>
            <div className="nmg-metric-value">{activeData ? activeData.summary.edges : '—'}</div>
          </div>
        </div>
        <div className="nmg-card">
          <div className="nmg-metric-content">
            <div className="nmg-metric-label">🧩 {dict.scopeApp}</div>
            <div className="nmg-metric-value">{activeData ? activeData.summary.app : '—'}</div>
          </div>
        </div>
        {activeData?.summary.engine ? (
          <div className="nmg-card">
            <div className="nmg-metric-content">
              <div className="nmg-metric-label">⚙️ {dict.scopeEngine}</div>
              <div className="nmg-metric-value">{activeData.summary.engine}</div>
            </div>
          </div>
        ) : null}
        <div className="nmg-card">
          <div className="nmg-metric-content">
            <div className="nmg-metric-label">💻 {dict.scopeFramework}</div>
            <div className="nmg-metric-value">{activeData ? activeData.summary.framework : '—'}</div>
          </div>
        </div>
        <div className="nmg-card">
          <div className="nmg-metric-content">
            <div className="nmg-metric-label">⚙️ {dict.metricControllers} / {dict.metricProviders}</div>
            <div className="nmg-metric-value">
              {activeData ? `${activeData.summary.controllers} / ${activeData.summary.providers}` : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="nmg-toolbar">
        <div className="nmg-search-box">
          <span className="nmg-search-icon">🔍</span>
          <input
            className="nmg-input"
            placeholder={dict.searchPlaceholder}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {availableScopes.map((s) => (
            <button
              key={s}
              className={`nmg-btn ${selectedScope === s ? 'active' : ''}`}
              onClick={() => setSelectedScope(s)}
            >
              {s === 'all' ? dict.scopeAll : getScopeLabel(s)}
              <span style={{ fontSize: 11, opacity: 0.75, marginLeft: 2 }}>{scopeCounts[s] ?? 0}</span>
            </button>
          ))}
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
          <button className={`nmg-btn ${view === 'graph' ? 'active' : ''}`} onClick={() => setView('graph')}>
            {dict.viewGraph}
          </button>
          <button className={`nmg-btn ${view === 'table' ? 'active' : ''}`} onClick={() => setView('table')}>
            {dict.viewTable}
          </button>
        </div>
      </div>

      {/* Main visualization: Graph or Table */}
      {view === 'graph' ? (
        <div className="nmg-card">
          <div className="nmg-card-header">
            <h3 className="nmg-card-title">{dict.graphTitle}</h3>
            <p className="nmg-card-desc">{dict.graphHint}</p>
          </div>
          <div className="nmg-card-body">
            <svg width={layout.width} height={layout.height} style={{ minWidth: '100%', display: 'block' }}>
              <defs>
                <marker id="nmg-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" fill="var(--color-border, #cbd5e1)" />
                </marker>
                <marker id="nmg-arrow-hi" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" fill="#2563eb" />
                </marker>
                <marker id="nmg-arrow-in" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" fill="#d97706" />
                </marker>
              </defs>

              {/* Dependency Edges */}
              {visibleEdges.map((e) => {
                const a = layout.pos.get(e.from);
                const b = layout.pos.get(e.to);
                if (!a || !b) return null;
                const x1 = a.x + layout.nodeW / 2;
                const y1 = a.y + layout.nodeH;
                const x2 = b.x + layout.nodeW / 2;
                const y2 = b.y;
                const isOut = focus === e.from;
                const isInbound = focus === e.to;
                const dim = !!focus && !isOut && !isInbound;
                const stroke = isOut ? '#2563eb' : isInbound ? '#d97706' : 'var(--color-border, #cbd5e1)';
                const my = (y1 + y2) / 2;
                return (
                  <path
                    key={`${e.from}->${e.to}`}
                    d={`M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isOut || isInbound ? 2 : 1.2}
                    strokeOpacity={dim ? 0.15 : 0.9}
                    markerEnd={isOut ? 'url(#nmg-arrow-hi)' : isInbound ? 'url(#nmg-arrow-in)' : 'url(#nmg-arrow)'}
                  />
                );
              })}

              {/* Module Nodes */}
              {visible.map((n) => {
                const p = layout.pos.get(n.id);
                if (!p) return null;
                const styleObj = scopeStyles[n.scope] || DEFAULT_SCOPE_STYLES.app;
                const dim = !!focus && focus !== n.id && !focusIn.has(n.id) && !focusOut.has(n.id);
                const isFocus = focus === n.id;
                return (
                  <g
                    key={n.id}
                    transform={`translate(${p.x},${p.y})`}
                    onMouseEnter={() => setHoveredId(n.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => setSelectedId(selectedId === n.id ? null : n.id)}
                    style={{ cursor: 'pointer', opacity: dim ? 0.28 : 1 }}
                  >
                    <rect
                      width={layout.nodeW}
                      height={layout.nodeH}
                      rx={8}
                      fill={styleObj.bg}
                      stroke={isFocus ? '#2563eb' : styleObj.border}
                      strokeWidth={isFocus ? 2 : 1}
                    />
                    <text x={10} y={15} fontSize={12} fontWeight={600} fill={styleObj.fg}>
                      {n.name.length > 20 ? `${n.name.slice(0, 19)}…` : n.name}
                    </text>
                    <text x={10} y={28} fontSize={10} fill={styleObj.fg} opacity={0.75}>
                      {n.isGlobal ? dict.globalTag : ''}
                      {n.controllers.length ? ` · C${n.controllers.length}` : ''}
                      {n.providers.length ? ` · P${n.providers.length}` : ''}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      ) : (
        <div className="nmg-card">
          <div className="nmg-card-header">
            <h3 className="nmg-card-title">{dict.tableTitle}</h3>
            <p className="nmg-card-desc">{dict.tableHint}</p>
          </div>
          <div className="nmg-card-body">
            <table className="nmg-table">
              <thead>
                <tr>
                  <th>{dict.colModule}</th>
                  <th>{dict.colScope}</th>
                  <th>{dict.colImports}</th>
                  <th>{dict.colImportedBy}</th>
                  <th style={{ textAlign: 'center' }}>{dict.colControllers}</th>
                  <th style={{ textAlign: 'center' }}>{dict.colProviders}</th>
                  <th>{dict.colSource}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((n) => {
                  const styleObj = scopeStyles[n.scope] || DEFAULT_SCOPE_STYLES.app;
                  return (
                    <tr
                      key={n.id}
                      style={{ cursor: 'pointer', background: selectedId === n.id ? 'var(--nmg-muted)' : undefined }}
                      onClick={() => setSelectedId(selectedId === n.id ? null : n.id)}
                    >
                      <td style={{ fontWeight: 600 }}>
                        {n.name}
                        {n.isGlobal && (
                          <span className="nmg-chip" style={{ marginLeft: 6, background: '#f1f5f9', color: '#475569' }}>
                            {dict.globalTag}
                          </span>
                        )}
                        {n.instances > 1 && (
                          <span style={{ fontSize: 10, color: 'var(--nmg-muted-fg)', marginLeft: 4 }}>
                            ×{n.instances}
                          </span>
                        )}
                      </td>
                      <td>
                        <span
                          className="nmg-scope-badge"
                          style={{ background: styleObj.bg, color: styleObj.fg, borderColor: styleObj.border }}
                        >
                          {getScopeLabel(n.scope)}
                        </span>
                      </td>
                      <td style={{ maxWidth: 280 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {n.imports
                            .filter((d) => visibleNameSet.has(d))
                            .map((d) => (
                              <span
                                key={d}
                                className="nmg-chip"
                                style={{ background: 'rgba(37,99,235,0.08)', color: '#1d4ed8' }}
                              >
                                {d}
                              </span>
                            ))}
                        </div>
                      </td>
                      <td style={{ maxWidth: 220 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {n.importedBy
                            .filter((d) => visibleNameSet.has(d))
                            .map((d) => (
                              <span
                                key={d}
                                className="nmg-chip"
                                style={{ background: 'rgba(100,116,139,0.08)', color: '#64748b' }}
                              >
                                {d}
                              </span>
                            ))}
                        </div>
                      </td>
                      <td style={{ textAlign: 'center' }}>{n.controllers.length}</td>
                      <td style={{ textAlign: 'center' }}>{n.providers.length}</td>
                      <td
                        style={{ fontSize: 11, color: 'var(--nmg-muted-fg)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        title={n.sources.join('\n')}
                      >
                        {n.sources[0] ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Selected Node Details Drawer/Card */}
      {selectedNode ? (
        <div className="nmg-card">
          <div className="nmg-card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h3 className="nmg-card-title">{selectedNode.name}</h3>
                <span
                  className="nmg-scope-badge"
                  style={{
                    background: (scopeStyles[selectedNode.scope] || DEFAULT_SCOPE_STYLES.app).bg,
                    color: (scopeStyles[selectedNode.scope] || DEFAULT_SCOPE_STYLES.app).fg,
                    borderColor: (scopeStyles[selectedNode.scope] || DEFAULT_SCOPE_STYLES.app).border,
                  }}
                >
                  {getScopeLabel(selectedNode.scope)}
                </span>
                {selectedNode.isGlobal && (
                  <span className="nmg-chip" style={{ background: '#f1f5f9', color: '#475569' }}>
                    {dict.globalTag}
                  </span>
                )}
              </div>
              <p className="nmg-card-desc" style={{ fontFamily: 'monospace' }}>
                {selectedNode.sources.join(' · ') || '—'}
                {selectedNode.instances > 1 ? ` | ${dict.instances} ×${selectedNode.instances}` : ''}
              </p>
            </div>
            <button className="nmg-btn" style={{ padding: '0 8px', height: 26 }} onClick={() => setSelectedId(null)}>
              ✕
            </button>
          </div>
          <div className="nmg-card-body">
            <div className="nmg-detail-grid">
              <div>
                <div className="nmg-detail-block-title">➔ {dict.detailImports}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedNode.imports.length ? (
                    selectedNode.imports.map((d) => (
                      <span key={d} className="nmg-chip" style={{ background: 'rgba(37,99,235,0.08)', color: '#1d4ed8' }}>
                        {d}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--nmg-muted-fg)' }}>—</span>
                  )}
                </div>
              </div>

              <div>
                <div className="nmg-detail-block-title">⬅ {dict.detailImportedBy}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedNode.importedBy.length ? (
                    selectedNode.importedBy.map((d) => (
                      <span key={d} className="nmg-chip" style={{ background: 'rgba(100,116,139,0.08)', color: '#64748b' }}>
                        {d}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--nmg-muted-fg)' }}>—</span>
                  )}
                </div>
              </div>

              <div>
                <div className="nmg-detail-block-title">🌐 {dict.detailGlobals}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedNode.globalsInjected.length ? (
                    selectedNode.globalsInjected.map((d) => (
                      <span key={d} className="nmg-chip" style={{ background: 'rgba(100,116,139,0.08)', color: '#64748b' }}>
                        {d}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--nmg-muted-fg)' }}>—</span>
                  )}
                </div>
              </div>

              <div>
                <div className="nmg-detail-block-title">⚡ {dict.detailRuntime}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedNode.importsRuntime.length ? (
                    selectedNode.importsRuntime.map((d) => (
                      <span key={d} className="nmg-chip" style={{ background: 'rgba(100,116,139,0.08)', color: '#64748b' }}>
                        {d}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--nmg-muted-fg)' }}>—</span>
                  )}
                </div>
              </div>

              <div>
                <div className="nmg-detail-block-title">🎮 {dict.detailControllers} ({selectedNode.controllers.length})</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedNode.controllers.length ? (
                    selectedNode.controllers.map((c) => (
                      <span key={c} className="nmg-chip" style={{ background: 'var(--nmg-muted)', color: 'var(--nmg-fg)' }}>
                        {c}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--nmg-muted-fg)' }}>—</span>
                  )}
                </div>
              </div>

              <div>
                <div className="nmg-detail-block-title">🔧 {dict.detailProviders} ({selectedNode.providers.length})</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedNode.providers.length ? (
                    selectedNode.providers.map((p) => (
                      <span key={p} className="nmg-chip" style={{ background: 'var(--nmg-muted)', color: 'var(--nmg-fg)' }}>
                        {p}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--nmg-muted-fg)' }}>—</span>
                  )}
                </div>
              </div>

              <div>
                <div className="nmg-detail-block-title">📤 {dict.detailExports} ({selectedNode.exports.length})</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedNode.exports.length ? (
                    selectedNode.exports.map((e) => (
                      <span key={e} className="nmg-chip" style={{ background: 'var(--nmg-muted)', color: 'var(--nmg-fg)' }}>
                        {e}
                      </span>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--nmg-muted-fg)' }}>—</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
