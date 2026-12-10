import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Crosshair, Filter } from 'lucide-react'
import type { ReplaySummary, WindowClass, WindowResult } from '@/domain/types'
import { formatClockUtc, formatInt, formatMoney, formatPrice, formatShares, formatSignedMoney, pnlTone } from '@/domain/format'
import { Badge } from './components'

const CLASS_LABEL: Record<WindowClass, string> = {
  paired: 'Paired',
  'one-sided': 'One-sided',
  none: 'No fill',
  excluded: 'Excluded',
}

type Filter = 'all' | WindowClass

function ClassPill({ cls }: { cls: WindowClass }) {
  return <span className={`class-pill class-${cls}`}>{CLASS_LABEL[cls]}</span>
}

function Pnl({ value }: { value: number }) {
  const tone = pnlTone(value)
  const cls = tone === 'positive' ? 'pnl-pos' : tone === 'negative' ? 'pnl-neg' : 'pnl-flat'
  return <span className={`num ${cls}`}>{formatSignedMoney(value)}</span>
}

function DetailPanel({ r }: { r: WindowResult }) {
  return (
    <div className="detail-grid">
      <div className="detail-block">
        <h3>Position</h3>
        <div className="kv"><span className="k">Up filled</span><span className="v">{formatShares(r.upFilled)}</span></div>
        <div className="kv"><span className="k">Down filled</span><span className="v">{formatShares(r.downFilled)}</span></div>
        <div className="kv"><span className="k">Merged pairs</span><span className="v">{formatShares(r.pairs)}</span></div>
        <div className="kv"><span className="k">Residual Up / Down</span><span className="v">{formatShares(r.residualUp)} / {formatShares(r.residualDown)}</span></div>
        <div className="kv"><span className="k">Outcome</span><span className="v">{r.outcome ?? 'missing'}</span></div>
      </div>
      <div className="detail-block">
        <h3>Cash flow</h3>
        <div className="kv"><span className="k">Reserved cash</span><span className="v">${formatMoney(r.reservedCash)}</span></div>
        <div className="kv"><span className="k">Entry cost</span><span className="v">${formatMoney(r.entryCost)}</span></div>
        <div className="kv"><span className="k">Pair spread</span><span className="v">{formatSignedMoney(r.pairSpread)}</span></div>
        <div className="kv"><span className="k">Exit proceeds</span><span className="v">${formatMoney(r.exitProceeds)}</span></div>
        <div className="kv"><span className="k">Exit fees</span><span className="v">−${formatMoney(r.exitFees)}</span></div>
        <div className="kv"><span className="k">Settlement</span><span className="v">${formatMoney(r.settlementProceeds)}</span></div>
        <div className="kv"><span className="k">Net</span><span className="v"><Pnl value={r.net} /></span></div>
      </div>
      <div className="detail-block">
        <h3>Fills ({r.fills.length})</h3>
        {r.fills.length === 0 ? (
          <div className="cell-sub">No fills in this window.</div>
        ) : (
          <div className="fill-list">
            {r.fills.map((f, i) => (
              <div className="fill-item" key={i}>
                <span className={`side-dot ${f.side === 'UP' ? 'side-up' : 'side-down'}`} />
                <span>{f.side}</span>
                <span>{formatShares(f.size)} @ {formatPrice(f.price)}</span>
                <span className="cell-sub">+{(f.atMs / 1000).toFixed(1)}s</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="detail-block">
        <h3>Exit legs</h3>
        {r.exits.length === 0 ? (
          <div className="cell-sub">{r.excludedReason ?? 'Nothing to exit.'}</div>
        ) : (
          r.exits.map((leg) => (
            <div key={leg.side} style={{ marginBottom: 8 }}>
              <div className="fill-item" style={{ marginBottom: 4 }}>
                <span className={`side-dot ${leg.side === 'UP' ? 'side-up' : 'side-down'}`} />
                <span>{leg.side}</span>
              </div>
              <div className="kv"><span className="k">Sold / requested</span><span className="v">{formatShares(leg.soldShares)} / {formatShares(leg.requestedShares)}</span></div>
              <div className="kv"><span className="k">Avg price</span><span className="v">{formatPrice(leg.avgPrice)}</span></div>
              <div className="kv"><span className="k">Fee</span><span className="v">−${formatMoney(leg.fee, 4)}</span></div>
              <div className="kv"><span className="k">Unsold → settlement</span><span className="v">{formatShares(leg.unsoldShares)} → ${formatMoney(leg.settlementPayout)}</span></div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

export function ResultsTable({ summary }: { summary: ReplaySummary }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [lossesOnly, setLossesOnly] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const pendingFocus = useRef<string | null>(null)

  const scored = useMemo(() => summary.results.filter((r) => r.windowClass !== 'excluded'), [summary])
  const losing = useMemo(() => scored.filter((r) => r.net < 0), [scored])

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: summary.results.length, paired: 0, 'one-sided': 0, none: 0, excluded: 0 }
    for (const r of summary.results) c[r.windowClass] += 1
    return c
  }, [summary])

  const rows = useMemo(() => {
    let list = filter === 'all' ? summary.results : summary.results.filter((r) => r.windowClass === filter)
    if (lossesOnly) list = list.filter((r) => r.windowClass !== 'excluded' && r.net < 0)
    return list
  }, [summary, filter, lossesOnly])

  // After a worst-window jump, scroll the row into view and focus its toggle.
  // The pending id lives in a ref so the effect synchronizes with the DOM
  // without triggering a cascading setState render. Respects reduced-motion.
  useEffect(() => {
    const id = pendingFocus.current
    if (!id) return
    pendingFocus.current = null
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const row = document.getElementById(`row-${id}`)
    row?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
    document.getElementById(`row-toggle-${id}`)?.focus({ preventScroll: true })
  }, [expanded, filter, lossesOnly])

  const jumpToWorst = () => {
    if (scored.length === 0) return
    // Lowest net among scored rows; deterministic tie-break by id.
    let worst = scored[0]!
    for (const r of scored) {
      if (r.net < worst.net || (r.net === worst.net && r.id < worst.id)) worst = r
    }
    pendingFocus.current = worst.id
    setFilter('all')
    setLossesOnly(false)
    setExpanded(worst.id)
  }

  const filters: { value: Filter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'paired', label: 'Paired' },
    { value: 'one-sided', label: 'One-sided' },
    { value: 'none', label: 'No fill' },
    { value: 'excluded', label: 'Excluded' },
  ]

  const emptyMessage =
    lossesOnly && losing.length === 0
      ? 'No losing windows in this run.'
      : 'No windows match these filters.'

  return (
    <div className="card window-ledger">
      <div className="ledger-heading">
        <h3 id="ledger-title">Five-minute windows</h3>
        <span className="cell-sub" aria-live="polite">{formatInt(rows.length)} shown · {formatInt(scored.length)} scored</span>
      </div>
      <div className="table-toolbar">
        <div className="filter-chips" role="group" aria-label="Filter windows by class">
          {filters.map((f) => (
            <button
              key={f.value}
              type="button"
              className="chip"
              aria-pressed={filter === f.value && !lossesOnly}
              onClick={() => { setFilter(f.value); setLossesOnly(false) }}
            >
              {f.label}
              <span className="chip-count">{counts[f.value]}</span>
            </button>
          ))}
        </div>
        <span className="toolbar-divider" aria-hidden="true" />
        <button
          type="button"
          className="chip chip-action"
          aria-pressed={lossesOnly}
          onClick={() => { setLossesOnly((v) => !v); setFilter('all') }}
          title="Show only scored windows with net after fees below zero"
        >
          <Filter size={12} /> Losses only
          <span className="chip-count">{losing.length}/{scored.length}</span>
        </button>
        <button
          type="button"
          className="chip chip-action"
          onClick={jumpToWorst}
          disabled={scored.length === 0}
          title="Open the scored window with the lowest net result."
        >
          <Crosshair size={12} /> Worst window
        </button>
      </div>
      <div className="table-scroll">
        <table className="data" aria-labelledby="ledger-title">
          <thead>
            <tr>
              <th style={{ width: 28 }} aria-label="Expand" />
              <th>Window (UTC)</th>
              <th>Class</th>
              <th className="right">Up / Down</th>
              <th className="right">Pairs</th>
              <th className="right">Residual</th>
              <th className="right">Net</th>
              <th>Outcome</th>
              <th>Feed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const open = expanded === r.id
              return (
                <FragmentRow
                  key={r.id}
                  r={r}
                  open={open}
                  onToggle={() => setExpanded(open ? null : r.id)}
                />
              )
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={9}>
                  <div className="empty" style={{ padding: 32 }}>
                    <div className="empty-sub">{emptyMessage}</div>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function FragmentRow({ r, open, onToggle }: { r: WindowResult; open: boolean; onToggle: () => void }) {
  const residual = r.residualUp + r.residualDown
  return (
    <>
      <tr id={`row-${r.id}`} className={`row-main${open ? ' is-open' : ''}`} onClick={onToggle}>
        <td>
          <button
            type="button"
            id={`row-toggle-${r.id}`}
            className="row-toggle"
            aria-expanded={open}
            aria-label={`${open ? 'Collapse' : 'Expand'} window ${formatClockUtc(r.startsAt)}`}
            onClick={(e) => { e.stopPropagation(); onToggle() }}
          >
            {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
        </td>
        <td>
          <div className="cell-window">{formatClockUtc(r.startsAt)}</div>
          <div className="cell-sub">{r.slug.replace('btc-updown-5m-', '#')}</div>
        </td>
        <td><ClassPill cls={r.windowClass} /></td>
        <td className="right num">{formatShares(r.upFilled)} / {formatShares(r.downFilled)}</td>
        <td className="right num">{formatShares(r.pairs)}</td>
        <td className="right num">{residual > 0 ? formatShares(residual) : '-'}</td>
        <td className="right"><Pnl value={r.net} /></td>
        <td>{r.outcome ? <Badge tone={r.outcome === 'UP' ? 'green' : 'red'}>{r.outcome}</Badge> : <span className="cell-sub">missing</span>}</td>
        <td>
          {r.health.status === 'ok' ? (
            <span className="cell-sub">ok{r.health.reconnects > 0 ? ` · ${r.health.reconnects}rc` : ''}</span>
          ) : (
            <Badge tone="amber">uncertain</Badge>
          )}
        </td>
      </tr>
      {open && (
        <tr className="row-detail">
          <td colSpan={9}>
            <DetailPanel r={r} />
          </td>
        </tr>
      )}
    </>
  )
}