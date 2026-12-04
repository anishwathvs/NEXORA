import { NavLink } from 'react-router-dom'
import { APP_MODULES, MODULE_GROUPS } from '../../app/modules'
import { cn } from '../../lib/cn'
import { Icon } from '../ui'
import { Logo } from './Logo'

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center border-b border-line px-5">
        <Logo />
      </div>
      <nav aria-label="Primary" className="flex-1 overflow-y-auto px-3 py-5">
        {MODULE_GROUPS.map((group) => (
          <div key={group} className="mb-6 last:mb-0">
            <p className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-fg-subtle">{group}</p>
            <ul className="space-y-0.5">
              {APP_MODULES.filter((m) => m.group === group).map((module) => (
                <li key={module.id}>
                  <NavLink
                    to={module.path}
                    end={module.path === '/'}
                    onClick={onNavigate}
                    className={({ isActive }) =>
                      cn(
                        'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                        isActive
                          ? 'bg-primary-500/10 text-fg ring-1 ring-inset ring-primary-500/25'
                          : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon
                          name={module.icon}
                          className={cn(isActive ? 'text-accent-400' : 'text-fg-subtle group-hover:text-fg-muted')}
                        />
                        <span className="truncate">{module.label}</span>
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="border-t border-line px-5 py-4 text-xs text-fg-subtle">Phase 1 · Foundation</div>
    </div>
  )
}
