import type { ReactNode } from 'react'
import { Spinner } from '../components/ui'
import { SignInPage } from '../features/auth/SignInPage'
import { useAuth } from '../lib/auth/context'

export function FullPageSpinner({ label }: { label: string }) {
  return (
    <div className="grid min-h-[50vh] place-items-center text-primary-600">
      <Spinner size={24} label={label} />
    </div>
  )
}

/** Everything inside the shell requires a verified session. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  if (status === 'restoring') return <FullPageSpinner label="Restoring session" />
  if (status === 'signed-out') return <SignInPage />
  return <>{children}</>
}
