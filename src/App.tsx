import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bitcoin,
  Bookmark,
  CheckCircle2,
  CircleDashed,
  Clock,
  Coins,
  Columns2,
  Database,
  FileJson,
  FlaskConical,
  Gauge,
  Layers,
  Loader2,
  Percent,
  Radio,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  StopCircle,
  Timer,
  Trash2,
  TrendingUp,
  Upload,
  Wallet,
} from 'lucide-react'
import type { Capture, GateState, ReplayRunKind, ReplaySettings } from '@/domain/types'
import { DEFAULT_REPLAY_SETTINGS, ENGINE_VERSION, SCENARIO_PRESETS, activePreset, isDefaultSettings } from '@/domain/types'
import { captureHealth, replayCapture } from '@/domain/replay'
import { evaluateGate } from '@/domain/gate'
import { feePerShare, takerFee } from '@/domain/fees'
import { parseCaptureText } from '@/domain/validate'
import {
  formatDateUtc,
  formatDurationMs,
  formatInt,
  formatMoney,
  formatPct,
  formatShares,
  formatSignedMoney,
  formatTick,
  formatUtc,
  pnlTone,
} from '@/domain/format'
import {
  Badge,
  Card,
  CardHead,
  Collapsible,
  CoverageBar,
  ErrorBanner,
  GateCheckRow,
  NoticeBanner,
  ProvenanceTag,
  RangeField,
  Section,
  Segmented,
  Skeleton,
  Stat,
  Toggle,
} from '@/ui/components'
import { ResultsTable } from '@/ui/ResultsTable'
import { Discovery } from '@/ui/Discovery'
import { HypeLive } from '@/ui/HypeLive'
import { MarketBoard } from '@/ui/MarketBoard'
import { LiveDashboard } from '@/ui/LiveDashboard'
import { MethodSources } from '@/ui/MethodSources'

type Status = 'empty' | 'loading' | 'ready' | 'error'


const GATE_VISUAL: Record<GateState, { tone: 'amber' | 'blue' | 'red' | 'green' | 'grey'; icon: typeof FlaskConical; label: string }> = {
  sample: { tone: 'amber', icon: FlaskConical, label: 'Sample' },
  inconclusive: { tone: 'blue', icon: CircleDashed, label: 'Inconclusive' },
  stop: { tone: 'red', icon: StopCircle, label: 'Stop' },
  advance: { tone: 'green', icon: CheckCircle2, label: 'Advance' },
  pending: { tone: 'grey', icon: CircleDashed, label: 'Pending' },
}

const liveEnabled = import.meta.env.MODE === 'live'

export default function App() {
  const [page, setPage] = useState(() => location.hash)
  const discovery = liveEnabled && page === '#strategies'
  const hype = liveEnabled && page === '#hype'
  const marketBoard = liveEnabled && page === '#markets'
  const isLive = liveEnabled && (!page || page === '#live' || discovery || hype || marketBoard)
  useEffect(() => {
    const navigate = () => setPage(location.hash)
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    if (!page || page === '#live' || page === '#hype' || page === '#markets' || page === '#strategies' || page === '#lab') window.scrollTo(0, 0)
    else document.getElementById(page.slice(1))?.scrollIntoView()
  }, [page])
  const [capture, setCapture] = useState<Capture | null>(null)
  const [status, setStatus] = useState<Status>('empty')
  const [error, setError] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [settings, setSettings] = useState<ReplaySettings>(DEFAULT_REPLAY_SETTINGS)
  const [runKind, setRunKind] = useState<ReplayRunKind>('base')
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const health = useMemo(() => (capture ? captureHealth(capture) : null), [capture])
  const summary = useMemo(
    () => (capture ? replayCapture(capture, settings, runKind) : null),
    [capture, settings, runKind],
  )
  const gate = useMemo(
    () => (capture && health && summary ? evaluateGate(capture, health, summary) : null),
    [capture, health, summary],
  )

  const applyText = useCallback((text: string, name: string | null) => {
    const result = parseCaptureText(text)
    if (result.ok && result.capture.source === 'recorded') {
      setCapture(result.capture)
      setFileName(name)
      setError(null)
      setStatus('ready')
    } else {
      setCapture(null)
      setFileName(null)
      setError(result.ok ? 'Choose a recorded BTC capture. Synthetic captures are disabled.' : result.error)
      setStatus('error')
    }
  }, [])

  const handleFile = useCallback(
    async (file: File) => {
      setStatus('loading')
      setError(null)
      try {
        const text = await file.text()
        applyText(text, file.name)
      } catch (e) {
        setCapture(null)
        setFileName(null)
        setError(e instanceof Error ? e.message : 'Could not read the file.')
        setStatus('error')
      }
    },
    [applyText],
  )

  const clear = useCallback(() => {
    setCapture(null)
    setFileName(null)
    setError(null)
    setStatus('empty')
    if (fileInput.current) fileInput.current.value = ''
  }, [])

  const update = useCallback((patch: Partial<ReplaySettings>) => {
    setSettings((s) => ({ ...s, ...patch }))
  }, [])

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setDragging(false)
      const file = e.dataTransfer.files?.[0]
      if (file) void handleFile(file)
    },
    [handleFile],
  )


  return (
    <div className="shell">
      <Header status={status} live={isLive} page={page} />

      <main className={isLive ? "main live-main" : "main"}>
        {marketBoard ? <MarketBoard /> : discovery ? <Discovery /> : hype ? <HypeLive /> : isLive ? <LiveDashboard /> : (
        <div className="container stack">
          <Hero gateState={gate?.state ?? null} capture={capture} status={status} />

          {status === 'error' && error && (
            <ErrorBanner title="That capture could not be loaded" detail={error} onRetry={clear} />
          )}

          {(status === 'empty' || status === 'error') && (
            <LoadCard
              dragging={dragging}
              onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onPick={() => fileInput.current?.click()}
            />
          )}

          {status === 'loading' && <LoadingState />}

          {status === 'ready' && capture && health && summary && gate && (
            <>
              <CaptureBar
                capture={capture}
                fileName={fileName}
                onClear={clear}
                onReplace={() => fileInput.current?.click()}
              />


              <GateCard gate={gate} />

              <Section
                id="capture"
                kicker="01 · Capture"
                title="24-hour capture setup and health"
                desc="A consecutive run of BTC five-minute windows. Coverage and feed certainty decide whether any result is trustworthy."
              >
                <CaptureSection capture={capture} health={health} />
              </Section>

              <Section
                id="market"
                kicker="02 · Market"
                title="Market, book and fee schedule"
                desc="Tick, minimum order size and the per-market taker coefficient. Fees are read per market, never assumed globally."
              >
                <MarketSection capture={capture} />
              </Section>

              <Section
                id="replay"
                kicker="03 · Replay"
                title="Replay controls"
                desc="Only reported sells of the same outcome at or below our bid can clear the queue. The conservative run doubles the estimated queue."
                action={
                  <Segmented
                    ariaLabel="Replay run kind"
                    value={runKind}
                    onChange={setRunKind}
                    options={[
                      { value: 'base', label: 'Base' },
                      { value: 'conservative', label: 'Conservative' },
                    ]}
                  />
                }
              >
                <ReplaySection settings={settings} runKind={runKind} update={update} onReset={() => setSettings(DEFAULT_REPLAY_SETTINGS)} />
              </Section>

              <Section
                id="results"
                kicker="04 · Results"
                title="Paper results"
                desc="Paired, one-sided and no-fill windows, excluded windows, exit costs and reserved cash. One capture is not a profitability claim."
              >
                <ResultsSection capture={capture} settings={settings} runKind={runKind} />
              </Section>
            </>
          )}

          <Section
            id="method"
            kicker="05 · Method"
            title="Method, provenance and sources"
            desc="The research posture behind this tool: verified facts, dated measurements, explicit assumptions and open unknowns."
          >
            <MethodSources />
          </Section>
        </div>
        )}
      </main>

      <Footer ready={status === 'ready'} />

      <input
        ref={fileInput}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        aria-label="Attach a capture JSON file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void handleFile(file)
        }}
      />
    </div>
  )
}

/* ---------------- header ---------------- */

function Header({ status, live, page }: { status: Status; live: boolean; page: string }) {
  return (
    <header className="header">
      <div className="container header-inner">
        <div className="brand">
          <span className="brand-mark">
            <svg viewBox="0 0 32 32" aria-hidden="true">
              <path d="M9 20.5 13.5 12l3 5 2.5-3.5L23 20.5" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="23" cy="20.5" r="2.1" fill="#fff" />
            </svg>
          </span>
          <span className="brand-text">
            <span className="brand-title">Polymarket Paper Lab</span>
            <span className="brand-sub">{liveEnabled ? 'Crypto · paper research' : 'BTC · market-making research'}</span>
          </span>
        </div>
        <nav className={liveEnabled ? 'nav paper-nav' : 'nav'} aria-label="Sections">
          {liveEnabled && <a aria-current={!page || page === '#live' ? 'page' : undefined} href="#live">BTC<span className="nav-extra"> live</span></a>}
          {liveEnabled && <a aria-current={page === '#hype' ? 'page' : undefined} href="#hype">HYPE<span className="nav-extra"> live</span></a>}
          {liveEnabled && <a aria-current={page === '#markets' ? 'page' : undefined} href="#markets">Markets</a>}
          {liveEnabled && <a aria-current={page === '#strategies' ? 'page' : undefined} href="#strategies">Strategies</a>}
          <a aria-current={!live && page !== '#method' ? 'page' : undefined} href="#lab">Replay<span className="nav-extra"> lab</span></a>
          {!live && status === 'ready' && <>
            <a className="lab-link" href="#capture">Capture</a>
            <a className="lab-link" href="#market">Market</a>
            <a className="lab-link" href="#replay">Controls</a>
            <a className="lab-link" href="#results">Results</a>
          </>}
          <a aria-current={page === '#method' ? 'page' : undefined} href="#method">Method</a>
        </nav>
        <div className="header-spacer" />
        <div className="header-badges">
          <Badge tone="green" dot>
            <ShieldCheck size={12} /> Paper only
          </Badge>
          {!live && status === 'ready' && (
            <span className="badge-hide-sm">
              <Badge tone="blue" dot>
                Recorded
              </Badge>
            </span>
          )}
        </div>
      </div>
    </header>
  )
}

/* ---------------- hero ---------------- */

function Hero({ gateState, capture, status }: { gateState: GateState | null; capture: Capture | null; status: Status }) {
  const gv = gateState ? GATE_VISUAL[gateState] : null
  return (
    <div className="hero">
      <div className="hero-kicker">
        <Activity size={14} /> Active experiment
      </div>
      <h1 className="hero-title">Can the spread cover the exit?</h1>
      <p className="hero-question">
        Replay both sides of a five-minute Bitcoin market. Compare paired fills with the cost of closing a single leg.
      </p>
      <div className="hero-meta">
        <Badge tone="accent">
          <Bitcoin size={12} /> BTC up/down · 5m
        </Badge>
        {gv && (
          <Badge tone={gv.tone} dot>
            <gv.icon size={12} /> Gate: {gv.label}
          </Badge>
        )}
        {capture && (
          <Badge tone="grey">
            <Layers size={12} /> {formatInt(capture.windows.length)} / {formatInt(capture.expectedWindows)} windows
          </Badge>
        )}
        {status === 'ready' && capture && (
          <Badge tone="grey">
            <Clock size={12} /> {formatDateUtc(capture.start)}
          </Badge>
        )}
      </div>
      <div className="hero-note">
        <Wallet size={16} />
        <span>
          Paper simulation only. A single 24-hour capture cannot establish profitability.
        </span>
      </div>
    </div>
  )
}

/* ---------------- load card ---------------- */

function LoadCard({
  dragging,
  onDragOver,
  onDragLeave,
  onDrop,
  onPick,
}: {
  dragging: boolean
  onDragOver: (e: React.DragEvent) => void
  onDragLeave: () => void
  onDrop: (e: React.DragEvent) => void
  onPick: () => void
}) {
  return (
    <Card className="card-pad">
      <div className="load-panel">
        <div>
          <div className="card-title" style={{ marginBottom: 8 }}>
            <Database size={16} /> Load a capture
          </div>
          <p className="section-desc" style={{ marginBottom: 16 }}>
            Open a recorded BTC capture. Your file is processed in this browser.
          </p>
          <div className="load-actions">
            <button type="button" className="btn btn-primary" onClick={onPick}>
              <Upload size={16} /> Attach capture JSON
            </button>
          </div>
        </div>
        <div
          className="dropzone"
          data-drag={dragging}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          role="button"
          tabIndex={0}
          aria-label="Drop a capture JSON file here"
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick() } }}
          onClick={onPick}
        >
          <FileJson size={26} />
          <div className="dropzone-title">Drop a capture here</div>
          <div className="dropzone-sub">
            BTC five-minute capture · JSON schema 0.1
          </div>
        </div>
      </div>
    </Card>
  )
}

/* ---------------- loading ---------------- */

function LoadingState() {
  return (
    <Card className="card-pad" aria-busy="true" aria-label="Loading capture">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18, color: 'var(--text-2)' }}>
        <Loader2 size={17} className="spin" /> Parsing capture and running replay…
      </div>
      <div className="stat-grid" style={{ marginBottom: 18 }}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div className="stat" key={i}>
            <Skeleton width="60%" height={11} />
            <div style={{ marginTop: 10 }}><Skeleton width="80%" height={22} /></div>
          </div>
        ))}
      </div>
      <div className="stack" style={{ gap: 10 }}>
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} height={16} width={`${90 - i * 12}%`} />
        ))}
      </div>
    </Card>
  )
}

/* ---------------- capture bar ---------------- */

function CaptureBar({
  capture,
  fileName,
  onClear,
  onReplace,
}: {
  capture: Capture
  fileName: string | null
  onClear: () => void
  onReplace: () => void
}) {
  return (
    <Card className="card-pad" style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', padding: '14px 20px' }}>
      <Badge tone="blue" dot>
        Recorded capture
      </Badge>
      <span className="mono" style={{ fontSize: 13, color: 'var(--text-2)' }}>{fileName ?? 'capture.json'}</span>
      <span className="cell-sub">
        {formatUtc(capture.start)} → {formatUtc(capture.end)}
      </span>
      <div style={{ flex: 1 }} />
      <button type="button" className="btn btn-sm" onClick={onReplace}>
        <RefreshCw size={14} /> Replace
      </button>
      <button type="button" className="btn btn-sm btn-ghost" onClick={onClear}>
        <Trash2 size={14} /> Clear
      </button>
    </Card>
  )
}

/* ---------------- gate ---------------- */

function GateCard({ gate }: { gate: ReturnType<typeof evaluateGate> }) {
  const gv = GATE_VISUAL[gate.state]
  const Icon = gv.icon
  const toneBg: Record<string, string> = {
    amber: 'var(--amber-soft)', blue: 'var(--blue-soft)', red: 'var(--red-soft)',
    green: 'var(--green-soft)', grey: 'var(--surface-3)',
  }
  const toneFg: Record<string, string> = {
    amber: 'var(--amber)', blue: 'var(--blue-ink)', red: 'var(--red)',
    green: 'var(--green)', grey: 'var(--text-2)',
  }
  return (
    <Card className="card-pad">
      <div className="gate">
        <div className="gate-icon" style={{ background: toneBg[gv.tone], color: toneFg[gv.tone], borderColor: 'transparent' }}>
          <Icon size={20} />
        </div>
        <div className="gate-body">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="gate-headline">{gate.headline}</span>
            <Badge tone={gv.tone}>{gv.label}</Badge>
          </div>
          <p className="gate-detail">{gate.detail}</p>
          <div className="gate-checks">
            {gate.checks.map((c) => <GateCheckRow key={c.id} check={c} />)}
          </div>
        </div>
      </div>
    </Card>
  )
}

/* ---------------- capture section ---------------- */

function CaptureSection({ capture, health }: { capture: Capture; health: ReturnType<typeof captureHealth> }) {
  const c = capture.config
  return (
    <div className="grid-2">
      <Card>
        <CardHead title="Capture setup" icon={<Radio size={16} />} />
        <div className="card-body">
          <div className="detail-grid" style={{ padding: 0, gridTemplateColumns: '1fr 1fr' }}>
            <div className="detail-block">
              <h3>Window</h3>
              <div className="kv"><span className="k">Family</span><span className="v">btc-5m</span></div>
              <div className="kv"><span className="k">Duration</span><span className="v">5 min</span></div>
              <div className="kv"><span className="k">Expected</span><span className="v">{formatInt(capture.expectedWindows)}</span></div>
              <div className="kv"><span className="k">Horizon</span><span className="v">24 h</span></div>
            </div>
            <div className="detail-block">
              <h3>Quote plan</h3>
              <div className="kv"><span className="k">Quote after open</span><span className="v">{c.quoteAfterOpenSec}s</span></div>
              <div className="kv"><span className="k">Stop before close</span><span className="v">{c.stopQuotingBeforeCloseSec}s</span></div>
              <div className="kv"><span className="k">Exit before close</span><span className="v">{c.exitBeforeCloseSec}s</span></div>
              <div className="kv"><span className="k">Size / side</span><span className="v">{formatShares(c.quoteSizeShares)} sh</span></div>
            </div>
          </div>
          <div style={{ marginTop: 14 }}>
            <div className="kv"><span className="k">Platform</span><span className="v">{capture.platform.protocol} · {capture.platform.feed}</span></div>
            <div className="kv"><span className="k">Taker delay at capture</span><span className="v">{capture.platform.takerDelayMs} ms</span></div>
            {capture.platform.note && <p className="field-hint" style={{ marginTop: 8 }}>{capture.platform.note}</p>}
          </div>
        </div>
      </Card>

      <Card>
        <CardHead
          title="Capture health"
          icon={<Gauge size={16} />}
          action={<Badge tone={health.usable ? 'green' : 'red'}>{health.usable ? 'Usable' : 'Below gate'}</Badge>}
        />
        <div className="card-body">
          <CoverageBar coverage={health.coverage} usable={health.usable} />
          <div className="coverage-legend">
            <span><span className="swatch" style={{ background: 'var(--green)' }} /> {formatInt(health.presentWindows)} present</span>
            <span><span className="swatch" style={{ background: 'var(--red)' }} /> {formatInt(health.missingWindows)} missing</span>
            <span><span className="swatch" style={{ background: 'var(--amber)' }} /> {formatInt(health.uncertainWindows)} uncertain</span>
          </div>
          <div className="stat-grid" style={{ marginTop: 16, gridTemplateColumns: '1fr 1fr' }}>
            <Stat label="Coverage" value={formatPct(health.coverage)} sub={`gate ≥ ${formatPct(0.95, 0)}`} />
            <Stat label="Uncertain share" value={formatPct(health.uncertainShare)} sub={`gate ≤ ${formatPct(0.05, 0)}`} />
            <Stat label="Reconnects" value={formatInt(health.reconnects)} />
            <Stat label="Sequence gaps" value={formatInt(health.sequenceGaps)} />
            <Stat label="Max feed gap" value={formatDurationMs(health.maxFeedGapMs)} />
            <Stat label="Scored windows" value={formatInt(health.presentWindows - health.uncertainWindows)} sub="excludes uncertain" />
          </div>
        </div>
      </Card>
    </div>
  )
}

/* ---------------- market section ---------------- */

function MarketSection({ capture }: { capture: Capture }) {
  const book = capture.windows[0]?.book
  const rate = book?.feeRate ?? capture.config.feeRate
  const tick = book?.tickSize ?? capture.config.tickSize
  const minSize = book?.minOrderSizeUsdc ?? capture.config.minOrderSizeUsdc
  return (
    <Card>
      <CardHead title="BTC up/down 5m · book and fees" icon={<Coins size={16} />} />
      <div className="card-body">
        <div className="stat-grid" style={{ marginBottom: 18 }}>
          <Stat label="Tick size" value={formatTick(tick)} sub="price increment" />
          <Stat label="Min order" value={`$${formatMoney(minSize)}`} sub="USDC notional, not shares" />
          <Stat label="Taker coefficient" value={rate.toFixed(2)} sub="BTC 5m / 15m today" tone="accent" />
          <Stat label="Maker fee" value="$0.00" sub="makers pay zero trading fee" />
        </div>
        <div className="fee-explainer">
          <div>
            <div className="fee-formula">
              fee = <span className="var">C</span> × <span className="var">rate</span> × <span className="var">p</span> × (1 − <span className="var">p</span>)
            </div>
            <div className="fee-live" style={{ marginTop: 6 }}>
              C = shares, p = execution price. Verified against the official fee page on 2026-12-10.
            </div>
          </div>
          <div style={{ flex: 1 }} />
          <div className="fee-live">
            <div className="kv"><span className="k">Per share at 0.45</span><span className="v">${feePerShare(0.45, rate).toFixed(5)}</span></div>
            <div className="kv"><span className="k">Per share at 0.50 (peak)</span><span className="v">${feePerShare(0.5, rate).toFixed(5)}</span></div>
            <div className="kv"><span className="k">10 shares exiting at 0.45</span><span className="v">${takerFee(10, 0.45, rate).toFixed(5)}</span></div>
          </div>
        </div>
        <p className="field-hint" style={{ marginTop: 14 }}>
          The fee schedule is read per market (Gamma feesEnabled / feeSchedule or CLOB fd) and recorded
          per window. Other crypto series use 0.01. Entry fills that rest and are taken are maker fills
          (0 fee); exits against the book are taker. Rebates and liquidity rewards are zero in the base
          case; maker rebates start at $200k 30-day maker volume. Charged fees round to 5 dp.
        </p>
      </div>
    </Card>
  )
}

/* ---------------- replay section ---------------- */

function ReplaySection({
  settings,
  runKind,
  update,
  onReset,
}: {
  settings: ReplaySettings
  runKind: ReplayRunKind
  update: (patch: Partial<ReplaySettings>) => void
  onReset: () => void
}) {
  const preset = activePreset(settings)
  const isDefault = isDefaultSettings(settings)
  const timingModified =
    settings.pairGraceMs !== DEFAULT_REPLAY_SETTINGS.pairGraceMs ||
    settings.cancelLatencyMs !== DEFAULT_REPLAY_SETTINGS.cancelLatencyMs ||
    settings.exitDelayMs !== DEFAULT_REPLAY_SETTINGS.exitDelayMs
  const timingSummary = `${formatDurationMs(settings.pairGraceMs)} grace · ${formatDurationMs(settings.cancelLatencyMs)} cancel · ${formatDurationMs(settings.exitDelayMs)} exit${timingModified ? ' · modified' : ''}`

  return (
    <Card>
      <CardHead
        title="Fill and exit model"
        icon={<SlidersHorizontal size={16} />}
        action={
          <button type="button" className="btn btn-sm btn-ghost" onClick={onReset}>
            <RefreshCw size={14} /> Reset defaults
          </button>
        }
      />
      <div className="card-body">
        <div className="provenance-line">
          <ProvenanceTag kind="assumption" />
          <span>The public book does not show our queue position. The model ignores buys and trades with unknown direction when estimating fills.</span>
        </div>

        <div className="preset-row">
          <span className="preset-label"><Bookmark size={13} /> Stress presets</span>
          <button type="button" className="chip" aria-pressed={isDefault} onClick={onReset}>
            Defaults
          </button>
          {SCENARIO_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="chip"
              aria-pressed={preset?.id === p.id}
              title={p.hint}
              onClick={() => update({ ...DEFAULT_REPLAY_SETTINGS, ...p.patch })}
            >
              {p.label}
              <span className={`preset-dir preset-${p.direction}`}>{p.direction === 'optimistic' ? 'optimistic' : 'pessimistic'}</span>
            </button>
          ))}
          {!isDefault && !preset && <Badge tone="grey">Custom</Badge>}
        </div>

        {runKind === 'conservative' && (
          <div style={{ margin: '4px 0 16px' }}>
            <NoticeBanner>
              The conservative run doubles the estimated queue to {settings.queueAheadShares * 2} shares.
            </NoticeBanner>
          </div>
        )}

        <div className="control-grid">
          <RangeField
            label="Queue ahead (estimate)"
            hint="Sellers must trade through these shares before our bid can fill."
            value={settings.queueAheadShares}
            min={0}
            max={100}
            step={1}
            display={`${settings.queueAheadShares} sh`}
            onChange={(v) => update({ queueAheadShares: v })}
          />
          <Toggle
            label="Allow partial fills"
            hint="When off, a single eligible sale must cover the entire remaining bid after the queue clears."
            checked={settings.allowPartialFills}
            onChange={(v) => update({ allowPartialFills: v })}
          />
        </div>

        <Collapsible title="Advanced timing" summary={timingSummary}>
          <div className="control-grid">
            <RangeField
              label="Pair grace period"
              hint="After the first fill, how long the second side may complete the pair before a cancel is sent."
              value={settings.pairGraceMs}
              min={0}
              max={30_000}
              step={500}
              display={formatDurationMs(settings.pairGraceMs)}
              onChange={(v) => update({ pairGraceMs: v })}
            />
            <RangeField
              label="Cancellation latency"
              hint="Model assumption for exchange cancel latency. Not the 150 ms itode taker hold, which applies to marketable orders."
              value={settings.cancelLatencyMs}
              min={0}
              max={2_000}
              step={50}
              display={formatDurationMs(settings.cancelLatencyMs)}
              onChange={(v) => update({ cancelLatencyMs: v })}
            />
            <RangeField
              label="Exit delay (taker)"
              hint="Delay before sampling executable exit depth. Above 0 ms it excludes windows lacking an after-delay snapshot."
              value={settings.exitDelayMs}
              min={0}
              max={1_000}
              step={10}
              display={formatDurationMs(settings.exitDelayMs)}
              onChange={(v) => update({ exitDelayMs: v })}
            />
          </div>
        </Collapsible>

        <div className="field" style={{ marginTop: 16 }}>
          <div className="field-label"><span>Engine</span></div>
          <div className="field-hint">
            Deterministic replay v{ENGINE_VERSION}. Pure function over the capture; same inputs give
            the same result. Spread is counted once through execution prices.
          </div>
          <div style={{ marginTop: 8 }}>
            <Badge tone="grey"><Timer size={12} /> {runKind === 'base' ? 'Base run' : 'Conservative run'}</Badge>
          </div>
        </div>
      </div>
    </Card>
  )
}

/* ---------------- results section ---------------- */

function ResultsSection({
  capture,
  settings,
  runKind,
}: {
  capture: Capture
  settings: ReplaySettings
  runKind: ReplayRunKind
}) {
  const base = useMemo(() => replayCapture(capture, settings, 'base'), [capture, settings])
  const cons = useMemo(() => replayCapture(capture, settings, 'conservative'), [capture, settings])
  const summary = runKind === 'base' ? base : cons

  const tone = pnlTone(summary.net)
  const netCls = tone === 'positive' ? 'positive' : tone === 'negative' ? 'negative' : 'flat'
  const belowBreakEven =
    summary.completionRate !== null &&
    summary.breakEvenCompletionRate !== null &&
    summary.completionRate < summary.breakEvenCompletionRate

  // Completion deltas are only meaningful on the same denominator. If the two
  // runs filled a different number of attempts, show n/a rather than a fake pp.
  const sameDenom = base.filledAttempts === cons.filledAttempts && base.filledAttempts > 0
  const completionDelta =
    sameDenom && base.completionRate !== null && cons.completionRate !== null
      ? `${((cons.completionRate - base.completionRate) * 100).toFixed(1)} pp`
      : 'n/a'

  return (
    <div className="stack">
      <Card>
        <CardHead
          title="Replay comparison"
          icon={<Columns2 size={16} />}
          action={<Badge tone="grey">same {formatInt(base.windowsPresent)} windows</Badge>}
        />
        <div className="card-body">
          <p className="field-hint" style={{ marginBottom: 14 }}>
            The conservative replay doubles the estimated queue. Both runs use the same capture.
          </p>
          <div className="compare-grid">
            <div className="compare-col" data-selected={runKind === 'base'}>
              <div className="compare-run">Base · net P&amp;L</div>
              <div className="compare-net num">{formatSignedMoney(base.net)}</div>
              <div className="kv"><span className="k">Paired</span><span className="v">{formatInt(base.paired)}</span></div>
              <div className="kv"><span className="k">Completion</span><span className="v">{formatPct(base.completionRate)} <span className="cell-sub">({base.paired}/{base.filledAttempts})</span></span></div>
            </div>
            <div className="compare-col" data-selected={runKind === 'conservative'}>
              <div className="compare-run">Conservative · net P&amp;L</div>
              <div className="compare-net num">{formatSignedMoney(cons.net)}</div>
              <div className="kv"><span className="k">Paired</span><span className="v">{formatInt(cons.paired)}</span></div>
              <div className="kv"><span className="k">Completion</span><span className="v">{formatPct(cons.completionRate)} <span className="cell-sub">({cons.paired}/{cons.filledAttempts})</span></span></div>
            </div>
            <div className="compare-col compare-delta">
              <div className="compare-run">Δ cons − base</div>
              <div className="compare-net num">{formatSignedMoney(cons.net - base.net)}</div>
              <div className="kv"><span className="k">Δ paired</span><span className="v">{formatInt(cons.paired - base.paired)}</span></div>
              <div className="kv"><span className="k">Δ completion</span><span className="v">{completionDelta}{!sameDenom && <span className="cell-sub"> (denominators differ)</span>}</span></div>
            </div>
          </div>
        </div>
      </Card>

      <Card>
        <div className="headline-net">
          <strong>Window results</strong>
          <span className="hn-label">
            {runKind} run · {formatInt(summary.windowsScored)} scored windows
          </span>
          <div style={{ flex: 1 }} />
          <Badge tone={runKind === 'base' ? 'blue' : 'amber'}>
            <TrendingUp size={12} /> {runKind === 'base' ? 'Base' : 'Conservative'} feeds table
          </Badge>
        </div>
        <div className="card-body">
          <div className="stat-grid">
            <Stat label="Paired" value={formatInt(summary.paired)} sub="both sides filled" tone="positive" />
            <Stat label="One-sided" value={formatInt(summary.oneSided)} sub="directional exposure" tone="accent" />
            <Stat label="No fill" value={formatInt(summary.noFills)} sub="neither bid filled" />
            <Stat label="Excluded" value={formatInt(summary.excluded)} sub="uncertain / unpriceable" tone="negative" />
            <Stat label="Completion" value={formatPct(summary.completionRate)} sub="paired / filled attempts" tag="modelled" />
            <Stat label="Break-even completion" value={formatPct(summary.breakEvenCompletionRate)} sub="arithmetic, not observed" tag="modelled" />
            <Stat label="Peak reserved cash" value={`$${formatMoney(summary.peakReservedCash)}`} sub="both bids reserved" />
            <Stat label="Exit fees" value={`−$${formatMoney(summary.exitFees)}`} sub="taker fees on exits" tone="negative" />
          </div>
        </div>
      </Card>

      <div className="grid-2">
        <Card>
          <CardHead title="Cash flow breakdown" icon={<Coins size={16} />} />
          <div className="card-body">
            <div className="kv"><span className="k">Pair spread (counted once)</span><span className="v pnl-pos">{formatSignedMoney(summary.pairSpread)}</span></div>
            <div className="kv"><span className="k">Exit proceeds</span><span className="v">${formatMoney(summary.exitProceeds)}</span></div>
            <div className="kv"><span className="k">Exit fees</span><span className="v pnl-neg">−${formatMoney(summary.exitFees)}</span></div>
            <div className="kv"><span className="k">Settlement proceeds</span><span className="v">${formatMoney(summary.settlementProceeds)}</span></div>
            <div className="kv"><span className="k">One-sided net</span><span className="v"><span className={pnlTone(summary.oneSidedNet) === 'negative' ? 'pnl-neg' : 'pnl-pos'}>{formatSignedMoney(summary.oneSidedNet)}</span></span></div>
            <div className="kv" style={{ borderTop: '1px solid var(--border)', marginTop: 6, paddingTop: 8 }}>
              <span className="k" style={{ fontWeight: 650, color: 'var(--text)' }}>Net</span>
              <span className="v" style={{ fontSize: 15 }}><span className={netCls === 'positive' ? 'pnl-pos' : netCls === 'negative' ? 'pnl-neg' : 'pnl-flat'}>{formatSignedMoney(summary.net)}</span></span>
            </div>
            <div className="kv"><span className="k">Completed pairs</span><span className="v">{formatShares(summary.completedPairs)} sh</span></div>
            <div className="kv"><span className="k">Residual shares exited</span><span className="v">{formatShares(summary.residualShares)} sh</span></div>
            <div className="kv"><span className="k">Missing windows</span><span className="v">{formatInt(summary.windowsMissing)}</span></div>
          </div>
        </Card>

        <Card>
          <CardHead title="How to read this" icon={<Percent size={16} />} />
          <div className="card-body">
            <p className="section-desc" style={{ marginBottom: 12 }}>
              Completion is the share of filled attempts that completed both sides. Break-even
              completion is the rate at which average pair gains offset average one-sided losses in
              this capture. Both are modelled outputs under the current assumptions, not observed
              market rates.
            </p>
            {summary.completionRate !== null && summary.breakEvenCompletionRate !== null ? (
              <NoticeBanner>
                {belowBreakEven
                  ? `Completion ${formatPct(summary.completionRate)} is below the break-even ${formatPct(summary.breakEvenCompletionRate)} in this capture. One-sided losses outweigh pair gains here.`
                  : `Completion ${formatPct(summary.completionRate)} is at or above the break-even ${formatPct(summary.breakEvenCompletionRate)} in this capture. This is still a single run, not evidence of profitability.`}
              </NoticeBanner>
            ) : (
              <NoticeBanner>Not enough filled attempts to compute a completion or break-even rate.</NoticeBanner>
            )}
            <p className="field-hint" style={{ marginTop: 12 }}>
              Unmatched shares are directional exposure. They exit against executable bid depth after
              the configured delay; whatever cannot sell is carried to official settlement. Merge only
              equal Up/Down quantities actually held.
            </p>
          </div>
        </Card>
      </div>

      <ResultsTable summary={summary} />
    </div>
  )
}

/* ---------------- footer ---------------- */

function Footer({ ready }: { ready: boolean }) {
  return (
    <footer className="footer">
      <div className="container footer-inner">
        <p className="footer-text">
          Polymarket Paper Lab · a read-only, paper-only research workbench. No wallet, no signing, no
          trading. Findings are labelled verified / measured / assumption / unknown. One capture is not
          a profitability claim.
        </p>
        <div className="footer-links">
          <a href="https://docs.polymarket.com/llms.txt" target="_blank" rel="noreferrer noopener">Polymarket docs</a>
          <a href="#method">Method &amp; sources</a>
          {ready ? <a href="#results">Results</a> : <a href="#lab">Import capture</a>}
        </div>
      </div>
    </footer>
  )
}
