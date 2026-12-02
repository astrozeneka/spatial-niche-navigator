import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import GLHeatmap from './GLHeatmap'
import Colorbar from './Colorbar'
import './App.css'

const KNN_COUNT = 20
const N_CLUSTER = 256
const DATA_DIR = '/data'

type Metadata = {
  n_cluster: number
  cell_types: string[]
  max_depth: number
}

type Scale = {
  vmin: number
  vmax: number
  label: string
}

type TreeNode = {
  node_id: number
  depth: number
  left: number
  right: number
  children?: TreeNode[]
}

function flattenTree(node: TreeNode, acc: TreeNode[] = []): TreeNode[] {
  acc.push(node)
  node.children?.forEach((c) => flattenTree(c, acc))
  return acc
}

// The node active at (col, row) is the deepest ancestor spanning that
// column whose depth doesn't exceed the hovered row (branches that end
// in a leaf above the hovered row stay highlighted below it).
function findActiveNode(nodes: TreeNode[], col: number, row: number): TreeNode | null {
  let best: TreeNode | null = null
  for (const n of nodes) {
    if (n.depth <= row && n.left <= col && col < n.right) {
      if (!best || n.depth > best.depth) best = n
    }
  }
  return best
}

type Rect = { x0: number; x1: number; y0: number; y1: number; kind: 'hover' | 'active' }

type ChordGroup = 'all' | 'responder' | 'non-responder'

const CHORD_GROUPS: { key: ChordGroup; label: string }[] = [
  { key: 'all', label: 'All samples' },
  { key: 'responder', label: 'Responder' },
  { key: 'non-responder', label: 'Non-responder' },
]

const RIGHT_TABS = ['D.E.', 'L.R and interactions', 'Enrichment'] as const

const MIN_LEFT_WIDTH = 500
const MAX_LEFT_WIDTH = 1600

type RightTab = (typeof RIGHT_TABS)[number]

function RightTabBar({ active, onChange }: { active: RightTab; onChange: (t: RightTab) => void }) {
  return (
    <div className="right-tab-bar">
      {RIGHT_TABS.map((t) => (
        <button
          key={t}
          type="button"
          className={`right-tab-button${t === active ? ' right-tab-button-active' : ''}`}
          onClick={() => onChange(t)}
        >
          {t}
        </button>
      ))}
    </div>
  )
}

type FigureSet = 'niche' | 'response'

const FIGURE_SETS: Record<FigureSet, { label: string; dir: string; volcanoXLabel: string }> = {
  niche: {
    label: 'Niche specific',
    dir: 'niche',
    volcanoXLabel: 'log2 fold change (Niche vs Other)',
  },
  response: {
    label: 'Responder vs. Non-responder',
    dir: 'response',
    volcanoXLabel: 'log2 fold change (Responder vs Non-responder)',
  },
}

function TabBar({ active, onChange }: { active: FigureSet; onChange: (s: FigureSet) => void }) {
  return (
    <div className="tab-bar">
      {(Object.keys(FIGURE_SETS) as FigureSet[]).map((key) => (
        <button
          key={key}
          type="button"
          className={`tab-button${key === active ? ' tab-button-active' : ''}`}
          onClick={() => onChange(key)}
        >
          {FIGURE_SETS[key].label}
        </button>
      ))}
    </div>
  )
}

function ChordGroupTabBar({ active, onChange }: { active: ChordGroup; onChange: (g: ChordGroup) => void }) {
  return (
    <div className="tab-bar">
      {CHORD_GROUPS.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          className={`tab-button${key === active ? ' tab-button-active' : ''}`}
          onClick={() => onChange(key)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

// Raw per-term row from the Enrichr/SpeedRichr API, as written by 1001_enrichr.py /
// 1011_enrichr_perniche.py: [rank, term, pvalue, zscore, combinedScore, genes, padj, oldP, oldPadj]
type EnrichrTermRow = [number, string, number, number, number, string[], number, number, number]

type EnrichrResult = Record<string, EnrichrTermRow[]>

const ENRICHR_TOP_N = 5

type EnrichrDirection = { key: string; label: string }

const ENRICHR_DIRECTIONS: Record<FigureSet, EnrichrDirection[]> = {
  response: [
    { key: 'non-responder', label: 'Non-responder' },
    { key: 'responder', label: 'Responder' },
  ],
  niche: [
    { key: 'niche', label: 'Niche' },
    { key: 'other', label: 'Other' },
  ],
}

const ENRICHR_OUT_DIR: Record<FigureSet, string> = {
  response: '1001_enrichr',
  niche: '1011_enrichr',
}

// Matches the DIRECTIONS filters in 1001_enrichr.py / 1011_enrichr_perniche.py:
// positive log2FoldChange -> responder / niche, negative -> non-responder / other.
const ENRICHR_DIRECTION_SIGN: Record<string, 1 | -1> = {
  responder: 1,
  'non-responder': -1,
  niche: 1,
  other: -1,
}

// Matches the volcano plot's direction coloring (005_deseq.R / 010_niche_specific_de.R):
// positive side (Responder / Niche) is red, negative side (Non-responder / Other) is blue.
const ENRICHR_DIRECTION_COLOR: Record<string, string> = {
  responder: '#c00000',
  niche: '#c00000',
  'non-responder': '#0056c0',
  other: '#0056c0',
}

type DeRow = { gene: string; log2FoldChange: number }

function parseDeCsv(text: string): DeRow[] {
  const lines = text.split('\n').filter((l) => l.length > 0)
  if (lines.length === 0) return []
  const header = lines[0].split(',')
  const geneIdx = header.indexOf('gene')
  const lfcIdx = header.indexOf('log2FoldChange')
  return lines.slice(1).map((line) => {
    const cols = line.split(',')
    return { gene: cols[geneIdx], log2FoldChange: Number(cols[lfcIdx]) }
  })
}

// The backing JSON is produced by Python's json.dump, which (unlike JS) happily
// emits bare Infinity/-Infinity/NaN tokens — invalid per strict JSON, so
// JSON.parse rejects them outright. Sanitize before parsing.
function parseLenientJson(text: string): unknown {
  const sanitized = text
    .replace(/-Infinity/g, '-1e308')
    .replace(/\bInfinity\b/g, '1e308')
    .replace(/\bNaN\b/g, 'null')
  return JSON.parse(sanitized)
}

const SIGNIFICANT_P = 0.05
const MOST_SIGNIFICANT_LOG10 = -5 // pvalue ~1e-5 or lower maps to the darkest color

function enrichrBarColor(pvalue: number): string {
  if (pvalue > SIGNIFICANT_P) return '#d9d9d9'
  const t = Math.min(
    1,
    Math.max(0, (Math.log10(SIGNIFICANT_P) - Math.log10(pvalue)) / (Math.log10(SIGNIFICANT_P) - MOST_SIGNIFICANT_LOG10)),
  )
  const light: [number, number, number] = [244, 150, 143]
  const dark: [number, number, number] = [139, 0, 0]
  const [r, g, b] = light.map((c, i) => Math.round(c + (dark[i] - c) * t))
  return `rgb(${r}, ${g}, ${b})`
}

function negLog10P(pvalue: number): number {
  return -Math.log10(Math.max(pvalue, 1e-300))
}

function EnrichrCard({ libraryName, rows }: { libraryName: string; rows: EnrichrTermRow[] }) {
  const top = [...rows].sort((a, b) => a[2] - b[2]).slice(0, ENRICHR_TOP_N)
  const maxScore = Math.max(1e-300, ...top.map((r) => negLog10P(r[2])))
  return (
    <div className="enrichr-card">
      <h4 className="enrichr-card-title">{libraryName}</h4>
      {top.length === 0 && <p className="enrichr-empty">No enriched terms</p>}
      {top.map((r) => (
        <div className="enrichr-row" key={r[1]} title={r[1]}>
          <div
            className="enrichr-bar"
            style={{ width: `${(negLog10P(r[2]) / maxScore) * 100}%`, background: enrichrBarColor(r[2]) }}
          />
          <span className="enrichr-label">{r[1]}</span>
        </div>
      ))}
    </div>
  )
}

type RowProps = {
  label: string
  src: string
  yTicks: (string | number)[]
  vmin: number
  vmax: number
  binsX?: number
  binsY?: number
  onHoverBin?: (col: number, row: number) => void
  onLeaveBin?: () => void
  onClickBin?: (col: number, row: number) => void
  highlights?: (Rect | null)[]
}

function Row({
  label,
  src,
  yTicks,
  vmin,
  vmax,
  binsX,
  binsY,
  onHoverBin,
  onLeaveBin,
  onClickBin,
  highlights,
}: RowProps) {
  return (
    <div className="row">
      <div className="y-ticks">
        {yTicks.map((tick) => (
          <span key={tick}>{tick}</span>
        ))}
      </div>
      <div className="heatmap-wrap">
        <GLHeatmap
          src={src}
          className="texture"
          binsX={binsX}
          binsY={binsY}
          onHoverBin={onHoverBin}
          onLeaveBin={onLeaveBin}
          onClickBin={onClickBin}
        />
        {highlights?.map(
          (r, i) =>
            r && (
              <div
                key={i}
                className={`highlight-box highlight-${r.kind}`}
                style={{
                  left: `${r.x0 * 100}%`,
                  width: `${(r.x1 - r.x0) * 100}%`,
                  top: `${r.y0 * 100}%`,
                  height: `${(r.y1 - r.y0) * 100}%`,
                }}
              />
            ),
        )}
      </div>
      <Colorbar vmin={vmin} vmax={vmax} label={label} />
    </div>
  )
}

function XTicks({ width, step = 32 }: { width: number; step?: number }) {
  const ticks = Array.from(
    { length: Math.floor((width - 1) / step) + 1 },
    (_, i) => i * step,
  )
  return (
    <div className="row">
      <div className="y-ticks" />
      <div className="x-ticks">
        {ticks.map((n) => (
          <span key={n} style={{ left: `${(n / (width - 1)) * 100}%` }}>
            {n}
          </span>
        ))}
      </div>
      <div className="legend" />
    </div>
  )
}

function App() {
  const [metadata, setMetadata] = useState<Metadata | null>(null)
  const [scale, setScale] = useState<Scale | null>(null)
  const [tree, setTree] = useState<TreeNode | null>(null)
  const [hovered, setHovered] = useState<TreeNode | null>(null)
  const [active, setActive] = useState<TreeNode | null>(null)
  const [fullscreen, setFullscreen] = useState<{ src: string; alt: string } | null>(null)
  const [figureSet, setFigureSet] = useState<FigureSet>('response')
  const [rightTab, setRightTab] = useState<RightTab>(RIGHT_TABS[0])
  const [chordGroup, setChordGroup] = useState<ChordGroup>('all')
  const [chordMissing, setChordMissing] = useState(false)
  const [heatmapMissing, setHeatmapMissing] = useState(false)
  const [leftWidth, setLeftWidth] = useState(900)
  const [enrichrByDirection, setEnrichrByDirection] = useState<
    Record<string, { status: 'loading' | 'ready' | 'missing'; result: EnrichrResult | null }>
  >({})
  const [deRows, setDeRows] = useState<DeRow[] | null>(null)
  const dragging = useRef(false)
  const { dir: figureDir, volcanoXLabel } = FIGURE_SETS[figureSet]

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (!dragging.current) return
      setLeftWidth((w) => Math.min(MAX_LEFT_WIDTH, Math.max(MIN_LEFT_WIDTH, w + e.movementX)))
    }
    function onMouseUp() {
      dragging.current = false
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  function handleDividerMouseDown(e: ReactMouseEvent) {
    e.preventDefault()
    dragging.current = true
  }

  useEffect(() => {
    fetch(`${DATA_DIR}/metadata_knn${KNN_COUNT}_k${N_CLUSTER}.json`)
      .then((r) => r.json())
      .then(setMetadata)
    fetch(`${DATA_DIR}/tree-heatmap-scale_knn${KNN_COUNT}_k${N_CLUSTER}.json`)
      .then((r) => r.json())
      .then(setScale)
    fetch(`${DATA_DIR}/niche-tree_knn${KNN_COUNT}_k${N_CLUSTER}.json`)
      .then((r) => r.json())
      .then(setTree)
  }, [])

  const flatNodes = useMemo(() => (tree ? flattenTree(tree) : []), [tree])

  useEffect(() => {
    setChordMissing(false)
    setHeatmapMissing(false)
  }, [active, chordGroup])

  useEffect(() => {
    if (!active) {
      setDeRows(null)
      return
    }
    let cancelled = false
    fetch(`${DATA_DIR}/${figureDir}/de_csv/${active.node_id}.csv`)
      .then((r) => (r.ok ? r.text() : ''))
      .then((text) => {
        if (cancelled) return
        // vite's dev server serves index.html (200 OK) for unmatched static
        // paths, so a missing CSV looks "ok" until the body is sniffed.
        setDeRows(parseDeCsv(/^\s*</.test(text) ? '' : text))
      })
      .catch(() => {
        if (!cancelled) setDeRows([])
      })
    return () => {
      cancelled = true
    }
  }, [active, figureDir])

  useEffect(() => {
    if (!active) {
      setEnrichrByDirection({})
      return
    }
    let cancelled = false
    const directions = ENRICHR_DIRECTIONS[figureSet]
    setEnrichrByDirection(
      Object.fromEntries(directions.map((d) => [d.key, { status: 'loading' as const, result: null }])),
    )
    directions.forEach((d) => {
      const url = `${DATA_DIR}/${ENRICHR_OUT_DIR[figureSet]}/per_node/${active.node_id}_${d.key}.json`
      fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          return r.text()
        })
        .then((text) => {
          if (cancelled) return
          // vite's dev server serves index.html (200 OK) for unmatched static
          // paths, so a missing data file looks "ok" until the body is sniffed.
          if (!/^\s*[[{]/.test(text)) throw new Error('not JSON')
          setEnrichrByDirection((prev) => ({
            ...prev,
            [d.key]: { status: 'ready', result: parseLenientJson(text) as EnrichrResult },
          }))
        })
        .catch(() => {
          if (cancelled) return
          setEnrichrByDirection((prev) => ({ ...prev, [d.key]: { status: 'missing', result: null } }))
        })
    })
    return () => {
      cancelled = true
    }
  }, [active, figureSet])

  if (!metadata || !scale) return <p>Loading…</p>

  const nRows = metadata.max_depth + 1

  function handleHover(col: number, row: number) {
    setHovered(findActiveNode(flatNodes, col, row))
  }

  function handleClick(col: number, row: number) {
    setActive(findActiveNode(flatNodes, col, row))
  }

  function treeRect(node: TreeNode, kind: Rect['kind']): Rect {
    return {
      x0: node.left / metadata!.n_cluster,
      x1: node.right / metadata!.n_cluster,
      y0: node.depth / nRows,
      y1: 1,
      kind,
    }
  }

  function spectrumRect(node: TreeNode, kind: Rect['kind']): Rect {
    return {
      x0: node.left / metadata!.n_cluster,
      x1: node.right / metadata!.n_cluster,
      y0: 0,
      y1: 1,
      kind,
    }
  }

  const treeHighlights = [
    active ? treeRect(active, 'active') : null,
    hovered && hovered !== active ? treeRect(hovered, 'hover') : null,
  ]
  const spectrumHighlights = [
    active ? spectrumRect(active, 'active') : null,
    hovered && hovered !== active ? spectrumRect(hovered, 'hover') : null,
  ]

  return (
    <div className="app-layout">
      <div className="left-column" style={{ width: leftWidth }}>
        <div className="chart-upper">
          <main className="chart-pane">
            <div className="chart">
              <Row
                label={scale.label}
                src={`${DATA_DIR}/tree-heatmap-bw_knn${KNN_COUNT}_k${N_CLUSTER}.png`}
                yTicks={Array.from({ length: nRows }, (_, i) => i)}
                vmin={scale.vmin}
                vmax={scale.vmax}
                binsX={metadata.n_cluster}
                binsY={nRows}
                onHoverBin={handleHover}
                onLeaveBin={() => setHovered(null)}
                onClickBin={handleClick}
                highlights={treeHighlights}
              />
              <Row
                label="Neighborhood spectrum"
                src={`${DATA_DIR}/niche-heatmap-bw_knn${KNN_COUNT}_k${N_CLUSTER}.png`}
                yTicks={metadata.cell_types}
                vmin={0}
                vmax={1}
                highlights={spectrumHighlights}
              />
              <XTicks width={metadata.n_cluster} />
              <p className="x-label">Niche</p>
            </div>
          </main>
        </div>
        <div className="chart-lower">
          <div className="canvas-placeholder" />
        </div>
      </div>
      <div className="divider" onMouseDown={handleDividerMouseDown} />
      <div className="right-column">
        <RightTabBar active={rightTab} onChange={setRightTab} />
        <div className="right-tab-content">
          {rightTab === 'D.E.' && (
            <div className="de-panel">
              <TabBar active={figureSet} onChange={setFigureSet} />
              <div className="de-scroll">
                <section className="de-section">
                  <h3 className="de-section-title">Volcano plot</h3>
                  {active ? (
                    <div
                      className="volcano-plot clickable"
                      onClick={() =>
                        setFullscreen({
                          src: `${DATA_DIR}/${figureDir}/volcano/${active.node_id}.png`,
                          alt: `Node ${active.node_id} volcano plot`,
                        })
                      }
                    >
                      <span className="volcano-ylabel">-log10(padj)</span>
                      <img
                        src={`${DATA_DIR}/${figureDir}/volcano/${active.node_id}.png`}
                        alt={`Node ${active.node_id} volcano plot`}
                      />
                      <span className="volcano-xlabel">{volcanoXLabel}</span>
                    </div>
                  ) : (
                    <p className="volcano-placeholder">Click a node to see its volcano plot.</p>
                  )}
                </section>
                <hr className="de-divider" />
                <section className="de-section">
                  <h3 className="de-section-title">GSEA lollipop plot</h3>
                  {active ? (
                    <img
                      className="side-image clickable"
                      src={`${DATA_DIR}/${figureDir}/lollipop/${active.node_id}.png`}
                      alt={`Node ${active.node_id} GSEA lollipop plot`}
                      onClick={() =>
                        setFullscreen({
                          src: `${DATA_DIR}/${figureDir}/lollipop/${active.node_id}.png`,
                          alt: `Node ${active.node_id} GSEA lollipop plot`,
                        })
                      }
                    />
                  ) : (
                    <p className="side-placeholder">Click a node to see its GSEA lollipop plot.</p>
                  )}
                </section>
                <hr className="de-divider" />
                <section className="de-section">
                  <h3 className="de-section-title">Enrichment network</h3>
                  {active ? (
                    <img
                      className="side-image clickable"
                      src={`${DATA_DIR}/${figureDir}/network/${active.node_id}.png`}
                      alt={`Node ${active.node_id} enrichment network`}
                      onClick={() =>
                        setFullscreen({
                          src: `${DATA_DIR}/${figureDir}/network/${active.node_id}.png`,
                          alt: `Node ${active.node_id} enrichment network`,
                        })
                      }
                    />
                  ) : (
                    <p className="side-placeholder">Click a node to see its enrichment network.</p>
                  )}
                </section>
              </div>
            </div>
          )}
          {rightTab === 'L.R and interactions' && (
            <div className="de-panel">
              <ChordGroupTabBar active={chordGroup} onChange={setChordGroup} />
              <div className="de-scroll">
                <section className="de-section">
                  <h3 className="de-section-title">CellChat chord diagram</h3>
                  {active ? (
                    chordMissing ? (
                      <p className="side-placeholder">No chord diagram available for node {active.node_id}.</p>
                    ) : (
                      <img
                        className="side-image clickable"
                        src={`${DATA_DIR}/chord/${chordGroup}/${active.node_id}.png`}
                        alt={`Node ${active.node_id} CellChat chord diagram`}
                        onError={() => setChordMissing(true)}
                        onClick={() =>
                          setFullscreen({
                            src: `${DATA_DIR}/chord/${chordGroup}/${active.node_id}.png`,
                            alt: `Node ${active.node_id} CellChat chord diagram`,
                          })
                        }
                      />
                    )
                  ) : (
                    <p className="side-placeholder">Click a node to see its CellChat chord diagram.</p>
                  )}
                </section>
                <hr className="de-divider" />
                <section className="de-section">
                  <h3 className="de-section-title">Cell-cell proximity heatmap</h3>
                  {active ? (
                    heatmapMissing ? (
                      <p className="side-placeholder">No proximity heatmap available for node {active.node_id}.</p>
                    ) : (
                      <img
                        className="side-image clickable"
                        src={`${DATA_DIR}/proximity/${chordGroup}/${active.node_id}.png`}
                        alt={`Node ${active.node_id} cell-cell proximity heatmap`}
                        onError={() => setHeatmapMissing(true)}
                        onClick={() =>
                          setFullscreen({
                            src: `${DATA_DIR}/proximity/${chordGroup}/${active.node_id}.png`,
                            alt: `Node ${active.node_id} cell-cell proximity heatmap`,
                          })
                        }
                      />
                    )
                  ) : (
                    <p className="side-placeholder">Click a node to see its cell-cell proximity heatmap.</p>
                  )}
                </section>
              </div>
            </div>
          )}
          {rightTab === 'Enrichment' && (
            <div className="enrichr-panel">
              <TabBar active={figureSet} onChange={setFigureSet} />
              <div className="enrichr-scroll">
                <div className="enrichr-volcano">
                  {active ? (
                    <div
                      className="volcano-plot clickable"
                      onClick={() =>
                        setFullscreen({
                          src: `${DATA_DIR}/${figureDir}/volcano/${active.node_id}.png`,
                          alt: `Node ${active.node_id} volcano plot`,
                        })
                      }
                    >
                      <span className="volcano-ylabel">-log10(padj)</span>
                      <img
                        src={`${DATA_DIR}/${figureDir}/volcano/${active.node_id}.png`}
                        alt={`Node ${active.node_id} volcano plot`}
                      />
                      <span className="volcano-xlabel">{volcanoXLabel}</span>
                    </div>
                  ) : (
                    <p className="volcano-placeholder">Click a node to see its volcano plot.</p>
                  )}
                </div>
                <div className="enrichr-genesets">
                  {ENRICHR_DIRECTIONS[figureSet].map((d) => {
                    const genes = active
                      ? (deRows ?? [])
                          .filter((r) => Math.sign(r.log2FoldChange) === ENRICHR_DIRECTION_SIGN[d.key])
                          .map((r) => r.gene)
                      : []
                    return (
                      <div className="enrichr-geneset" key={d.key}>
                        <h4 className="enrichr-geneset-title">
                          {d.label} input genes ({genes.length})
                        </h4>
                        <textarea
                          className="enrichr-geneset-textarea"
                          readOnly
                          value={genes.join('\n')}
                          placeholder={active ? '' : 'Click a node to see its input genes.'}
                          style={{ color: ENRICHR_DIRECTION_COLOR[d.key] }}
                        />
                      </div>
                    )
                  })}
                </div>
                {!active ? (
                  <p className="side-placeholder">Click a node to see its enrichment results.</p>
                ) : (
                  <div className="enrichr-columns">
                    {ENRICHR_DIRECTIONS[figureSet].map((d) => {
                      const entry = enrichrByDirection[d.key]
                      const libraries = entry?.result ? Object.keys(entry.result) : []
                      return (
                        <div className="enrichr-column" key={d.key}>
                          <h4 className="enrichr-column-title">{d.label}</h4>
                          {entry?.status === 'loading' ? (
                            <p className="side-placeholder">Loading…</p>
                          ) : entry?.status === 'missing' ? (
                            <p className="side-placeholder">
                              No enrichment results available yet for node {active.node_id}.
                            </p>
                          ) : (
                            <div className="enrichr-grid">
                              {libraries.map((lib) => (
                                <EnrichrCard key={lib} libraryName={lib} rows={entry?.result?.[lib] ?? []} />
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      {fullscreen && (
        <div className="fullscreen-overlay" onClick={() => setFullscreen(null)}>
          <img className="fullscreen-image" src={fullscreen.src} alt={fullscreen.alt} />
        </div>
      )}
    </div>
  )
}

export default App
