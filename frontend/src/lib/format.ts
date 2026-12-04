/** Display formatting helpers. Never used to derive business values. */

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

export function formatDateTime(value: string | null | undefined): string {
  return value ? dateTime.format(new Date(value)) : '—'
}

export function formatDate(value: string | null | undefined): string {
  return value ? dateOnly.format(new Date(value)) : '—'
}

export function formatRelative(value: string | null | undefined, now = Date.now()): string {
  if (!value) return '—'
  const diff = new Date(value).getTime() - now
  const abs = Math.abs(diff)
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
  ]
  for (const [unit, ms] of units) {
    if (abs >= ms) return relative.format(Math.round(diff / ms), unit)
  }
  return 'just now'
}

export function shortAddress(address: string | null | undefined): string {
  if (!address) return '—'
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address
}

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—'
  return hash.length > 16 ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : hash
}

/** Formats a decimal string without losing precision (no float conversion). */
export function formatAmount(value: string | number | null | undefined, symbol?: string): string {
  if (value === null || value === undefined || value === '') return '—'
  const [int, frac = ''] = String(value).split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  // Full stored precision; only trailing zeros are dropped.
  const trimmed = frac.replace(/0+$/, '')
  const text = trimmed ? `${grouped}.${trimmed}` : grouped
  return symbol ? `${text} ${symbol}` : text
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat(undefined).format(n)
}

/** "BREAKING_CHANGE" → "Breaking change" */
export function humanize(value: string | null | undefined): string {
  if (!value) return '—'
  const s = value.toLowerCase().replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function displayUser(u: { displayName?: string | null; walletAddress: string } | null | undefined): string {
  if (!u) return '—'
  return u.displayName || shortAddress(u.walletAddress)
}
