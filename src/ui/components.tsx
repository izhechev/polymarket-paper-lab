import { useState, type CSSProperties, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDashed, Info, XCircle } from 'lucide-react'
import type { GateCheck, Provenance } from '@/domain/types'

type Tone = 'accent' | 'blue' | 'green' | 'red' | 'amber' | 'grey' | 'teal'

export function Badge({ tone = 'grey', dot = false, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  return (
    <span className={`badge badge-${tone}`}>
      {dot && <span className="dot" />}
      {children}
    </span>
  )
}

const PROVENANCE_LABEL: Record<Provenance, string> = {
  verified: 'Verified',
  measured: 'Measured',
  assumption: 'Assumption',
  modelled: 'Modelled',
  unknown: 'Unknown',
}

export function ProvenanceTag({ kind }: { kind: Provenance }) {
  return <span className={`tag tag-${kind}`}>{PROVENANCE_LABEL[kind]}</span>
}

export function Stat({
  label,
  value,
  sub,
  tone,
  icon,
  tag,
}: {
  label: string
  value: ReactNode
  sub?: ReactNode
  tone?: 'positive' | 'negative' | 'flat' | 'accent'
  icon?: ReactNode
  tag?: Provenance
}) {
  return (
    <div className="stat">
      <div className="stat-label">
        {icon}
        {label}
      </div>
      <div className={`stat-value num ${tone ?? ''}`}>{value}</div>
      {tag && <div className="stat-tag"><ProvenanceTag kind={tag} /></div>}
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  )
}

/**
 * A collapsible panel that keeps a summary line visible when closed, so
 * consequential assumptions can never hide. Used for advanced timing.
 */
export function Collapsible({
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  title: string
  summary: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="collapsible" data-open={open}>
      <button
        type="button"
        className="collapsible-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronDown size={16} className="collapsible-chevron" />
        <span className="collapsible-title">{title}</span>
        <span className="collapsible-summary">{summary}</span>
      </button>
      {open && <div className="collapsible-body">{children}</div>}
    </div>
  )
}

export function Section({
  id,
  kicker,
  title,
  desc,
  action,
  children,
}: {
  id: string
  kicker: string
  title: string
  desc?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="section" id={id}>
      <div className="section-head">
        <div>
          <div className="section-kicker">{kicker}</div>
          <h2 className="section-title">{title}</h2>
          {desc && <p className="section-desc">{desc}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

export function Card({ children, className = '', style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return <div className={`card ${className}`} style={style}>{children}</div>
}

export function CardHead({ title, icon, action }: { title: string; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card-head">
      <div className="card-title">
        {icon}
        {title}
      </div>
      {action}
    </div>
  )
}

export function CoverageBar({ coverage, usable }: { coverage: number; usable: boolean }) {
  const pct = Math.max(0, Math.min(1, coverage)) * 100
  const cls = usable ? '' : pct >= 80 ? 'warn' : 'bad'
  return (
    <div className="coverage">
      <div className="coverage-track" role="img" aria-label={`Window coverage ${pct.toFixed(1)} percent`}>
        <div className={`coverage-fill ${cls}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  ariaLabel: string
}) {
  return (
    <div className="segmented" role="group" aria-label={ariaLabel}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  hint?: string
}) {
  return (
    <div className="field">
      <button
        type="button"
        className="toggle"
        data-on={checked}
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
      >
        <span className="toggle-track">
          <span className="toggle-thumb" />
        </span>
        <span className="toggle-label">{label}</span>
      </button>
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  )
}

export function RangeField({
  label,
  hint,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange: (value: number) => void
}) {
  return (
    <div className="field">
      <div className="field-label">
        <span>{label}</span>
        <span className="field-value">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  )
}

export function EmptyState({
  icon,
  title,
  sub,
  action,
}: {
  icon: ReactNode
  title: string
  sub: string
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <div className="empty-title">{title}</div>
      <div className="empty-sub">{sub}</div>
      {action}
    </div>
  )
}

export function ErrorBanner({ title, detail, onRetry }: { title: string; detail: string; onRetry?: () => void }) {
  return (
    <div className="error-banner" role="alert">
      <AlertTriangle size={18} />
      <div style={{ flex: 1 }}>
        <div className="error-title">{title}</div>
        <div className="error-detail">{detail}</div>
      </div>
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          Dismiss
        </button>
      )}
    </div>
  )
}

export function NoticeBanner({ children }: { children: ReactNode }) {
  return (
    <div className="notice-banner">
      <Info size={16} />
      <div>{children}</div>
    </div>
  )
}

export function GateCheckRow({ check }: { check: GateCheck }) {
  const icon =
    check.state === 'pass' ? (
      <CheckCircle2 size={16} className="gc-icon gc-pass" />
    ) : check.state === 'fail' ? (
      <XCircle size={16} className="gc-icon gc-fail" />
    ) : (
      <CircleDashed size={16} className="gc-icon gc-pending" />
    )
  return (
    <div className="gate-check">
      {icon}
      <div>
        <div className="gc-label">{check.label}</div>
        <div className="gc-detail">{check.detail}</div>
      </div>
    </div>
  )
}

export function Skeleton({ width, height = 14 }: { width?: number | string; height?: number }) {
  return <div className="skeleton" style={{ width: width ?? '100%', height }} />
}