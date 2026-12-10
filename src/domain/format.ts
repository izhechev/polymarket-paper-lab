const moneyFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const compactFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
})

export function formatMoney(value: number, places = 2): string {
  if (!Number.isFinite(value)) return '-'
  if (places === 2) return moneyFormatter.format(value)
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  }).format(value)
}

export function formatSignedMoney(value: number): string {
  if (!Number.isFinite(value)) return '-'
  // Snap sub-half-cent values to zero so a tiny loss never renders "−0.00".
  if (Math.abs(value) < 0.005) return formatMoney(0)
  const sign = value > 0 ? '+' : '−'
  return `${sign}${formatMoney(Math.abs(value))}`
}

export function formatShares(value: number): string {
  if (!Number.isFinite(value)) return '-'
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 2,
  }).format(value)
}

export function formatInt(value: number): string {
  if (!Number.isFinite(value)) return '-'
  return compactFormatter.format(value)
}

export function formatPct(value: number | null, places = 1): string {
  if (value === null || !Number.isFinite(value)) return '-'
  return `${(value * 100).toFixed(places)}%`
}

export function formatPrice(value: number | null, tickSize = 0.01): string {
  if (value === null || !Number.isFinite(value)) return '-'
  const places = tickSize >= 0.01 ? 2 : tickSize >= 0.001 ? 3 : 4
  return value.toFixed(places)
}

export function formatTick(tickSize: number): string {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return '-'
  if (tickSize >= 0.01) return `${Math.round(tickSize * 100)}¢`
  if (tickSize >= 0.001) return `${(tickSize * 100).toFixed(1)}¢`
  if (tickSize >= 0.0001) return `${(tickSize * 100).toFixed(2)}¢`
  return tickSize.toString()
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms)) return '-'
  if (ms < 1_000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} s`
  const minutes = Math.round(ms / 60_000)
  if (minutes < 90) return `${minutes} min`
  return `${(ms / 3_600_000).toFixed(1)} h`
}

export function formatUtc(iso: string, opts: { date?: boolean; seconds?: boolean } = {}): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '-'
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    ...(opts.seconds ? { second: '2-digit' } : {}),
    hour12: false,
  }).formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  const time = `${get('hour')}:${get('minute')}${opts.seconds ? `:${get('second')}` : ''}`
  return opts.date === false ? `${time} UTC` : `${get('day')} ${get('month')} · ${time} UTC`
}

export function formatDateUtc(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '-'
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date)
}

export function formatClockUtc(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '-'
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function shortId(id: string, length = 18): string {
  return id.length <= length ? id : `${id.slice(0, length)}…`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function pnlTone(value: number): 'positive' | 'negative' | 'flat' {
  // Match the 2-decimal display: sub-half-cent values read as flat.
  if (value >= 0.005) return 'positive'
  if (value <= -0.005) return 'negative'
  return 'flat'
}
