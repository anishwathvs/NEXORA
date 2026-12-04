export function Logo({ inverted = false }: { inverted?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill={inverted ? '#ffffff' : '#142b4f'} />
        <path d="M9 23V9l14 14V9" fill="none" stroke={inverted ? '#2563eb' : '#ffffff'} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="23" cy="9" r="2.4" fill="#0d9488" />
      </svg>
      <span className={`text-[15px] font-semibold tracking-[0.08em] ${inverted ? 'text-white' : 'text-ink'}`}>NEXORA</span>
    </span>
  )
}
