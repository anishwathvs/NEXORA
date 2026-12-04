import { NavLink } from 'react-router-dom'
import { navSections } from '../../app/navigation'
import { cn } from '../../lib/cn'
import { Icon } from '../ui'
import { Logo } from './Logo'

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={cn('fixed inset-0 z-30 bg-navy/30 transition-opacity lg:hidden', open ? 'opacity-100' : 'pointer-events-none opacity-0')}
      />
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-navy text-white transition-transform lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-label="Main navigation"
      >
        <div className="flex h-16 items-center justify-between px-5">
          <Logo inverted />
          <button type="button" className="rounded-md p-1 text-white/70 hover:text-white lg:hidden" onClick={onClose} aria-label="Close navigation">
            <Icon name="close" />
          </button>
        </div>
        <nav aria-label="Primary" className="flex-1 overflow-y-auto px-3 pb-6">
          {navSections.map((section) => (
            <div key={section.title} className="mt-5 first:mt-2">
              <p className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider text-white/45 uppercase">{section.title}</p>
              <ul className="space-y-0.5">
                {section.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.to === '/'}
                      onClick={onClose}
                      className={({ isActive }) =>
                        cn(
                          'flex items-center gap-3 rounded-lg px-3 py-2 text-[13.5px] transition-colors',
                          isActive ? 'bg-white/12 font-medium text-white' : 'text-white/70 hover:bg-white/6 hover:text-white',
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon name={item.icon} size={17} className={isActive ? 'text-primary-300' : undefined} />
                          {item.label}
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </aside>
    </>
  )
}
