import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { notificationsApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import { useAuth } from '../../lib/auth/context'
import { displayUser, shortAddress } from '../../lib/format'
import { Badge, Icon } from '../ui'
import { NetworkBadge, WalletMenuSection } from '../chain/WalletControls'

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const { user, signOut } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const unread = useQuery({
    queryKey: queryKeys.notifications.unreadCount,
    queryFn: () => notificationsApi.list({ unreadOnly: true, take: 1 }),
    refetchInterval: 60_000,
  })

  useEffect(() => {
    if (!menuOpen) return
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setMenuOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [menuOpen])

  const count = unread.data?.total ?? 0
  return (
    <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-line bg-surface/90 px-4 backdrop-blur sm:px-6">
      <button type="button" className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted lg:hidden" onClick={onMenu} aria-label="Open navigation">
        <Icon name="menu" size={20} />
      </button>
      <div className="flex-1" />
      <NetworkBadge />
      <Link
        to="/notifications"
        className="relative rounded-lg p-2 text-ink-muted hover:bg-surface-muted hover:text-ink"
        aria-label={count > 0 ? `Notifications, ${count} unread` : 'Notifications'}
      >
        <Icon name="bell" size={19} />
        {count > 0 ? (
          <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-primary-600 px-1 text-[10px] leading-4 font-semibold text-white">
            {count > 99 ? '99+' : count}
          </span>
        ) : null}
      </Link>
      <div className="relative" ref={menuRef}>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setMenuOpen((o) => !o)}
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? panelId : undefined}
          aria-label={`Account menu, ${displayUser(user)}`}
          className="flex items-center gap-2.5 rounded-lg border border-line py-1 pr-2 pl-1 hover:bg-surface-muted"
        >
          <span className="grid size-7 place-items-center rounded-md bg-primary-50 text-primary-700">
            <Icon name="wallet" size={15} />
          </span>
          <span className="hidden text-left sm:block">
            <span className="block text-[13px] leading-tight font-medium text-ink">{displayUser(user)}</span>
            {user?.displayName ? (
              <span className="block font-mono text-[11px] leading-tight text-ink-muted">{shortAddress(user.walletAddress)}</span>
            ) : null}
          </span>
          <Icon name="chevronDown" size={15} className="text-ink-muted" />
        </button>
        {menuOpen && user ? (
          <div id={panelId} role="group" aria-label="Account" className="absolute right-0 mt-2 w-72 rounded-card border border-line bg-surface p-1.5 shadow-raised">
            <div className="px-3 py-2.5">
              <p className="text-[13px] font-medium text-ink">{displayUser(user)}</p>
              <p className="mt-0.5 font-mono text-[11.5px] break-all text-ink-muted">{user.walletAddress}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Badge tone={user.role === 'ADMIN' ? 'navy' : 'neutral'} title="Assigned by the server">
                  {user.role === 'ADMIN' ? 'Platform admin' : 'User'}
                </Badge>
                <Badge tone="outline">{user.maintainerships.length} maintained project(s)</Badge>
              </div>
            </div>
            <WalletMenuSection onDone={() => setMenuOpen(false)} />
            <div className="my-1 border-t border-line" />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false)
                signOut()
              }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] text-ink hover:bg-surface-muted"
            >
              <Icon name="logout" size={16} /> Sign out
            </button>
          </div>
        ) : null}
      </div>
    </header>
  )
}
