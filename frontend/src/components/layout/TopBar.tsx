import { config } from '../../lib/config'
import { Badge, Button, Icon } from '../ui'
import { Logo } from './Logo'

export function TopBar({ onOpenMenu }: { onOpenMenu: () => void }) {
  return (
    <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-line bg-canvas/85 px-4 backdrop-blur sm:px-6">
      <Button variant="ghost" size="sm" className="lg:hidden" onClick={onOpenMenu} aria-label="Open navigation">
        <Icon name="menu" />
      </Button>
      <div className="lg:hidden">
        <Logo />
      </div>
      <div className="ml-auto flex items-center gap-3">
        <Badge tone="accent" className="hidden sm:inline-flex">
          {config.chainId === 80002 ? 'Polygon Amoy' : `Chain ${config.chainId}`}
        </Badge>
        {/* Wallet connection (MetaMask) is implemented in a later phase. */}
        <Button variant="secondary" size="sm" disabled title="Wallet connection is not available yet">
          <Icon name="wallet" size={16} />
          <span className="hidden sm:inline">Connect wallet</span>
        </Button>
      </div>
    </header>
  )
}
