import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ReplaySummary, WindowClass, WindowResult } from '@/domain/types'
import { formatClockUtc, formatMoney, formatPrice, formatShares, formatSignedMoney, pnlTone } from '@/domain/format'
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
  const [expanded, setExpanded] = useState<string | null>(null)

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: summary.results.length, paired: 0, 'one-sided': 0, none: 0, excluded: 0 }
    for (const r of summary.results) c[r.windowClass] += 1
    return c
  }, [summary])

  const rows = useMemo(
    () => (filter === 'all' ? summary.results : summary.results.filter((r) => r.windowClass === filter)),
    [summary, filter],
  )

  const filters: { value: Filter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'paired', label: 'Paired' },
    { value: 'one-sided', label: 'One-sided' },
    { value: 'none', label: 'No fill' },
    { value: 'excluded', label: 'Excluded' },
  ]

  return (
    <div className="card">
      <div className="table-toolbar">
        <div className="filter-chips" role="group" aria-label="Filter windows by class">
          {filters.map((f) => (
            <button
              key={f.value}
              type="button"
              className="chip"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
            >
              {f.label}
              <span className="chip-count">{counts[f.value]}</span>
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        <span className="cell-sub">{rows.length} shown · click a row for detail</span>
      </div>
      <div className="table-scroll">
        <table className="data">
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
                    <div className="empty-sub">No windows in this class.</div>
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
      <tr className={`row-main${open ? ' is-open' : ''}`} onClick={onToggle}>
        <td>
          <button
            type="button"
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
        <td className="right num">{residual > 0 ? formatShares(residual) : '—'}</td>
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