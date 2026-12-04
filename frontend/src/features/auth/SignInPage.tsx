import { useAuth } from '../../lib/auth/context'
import { getProvider } from '../../lib/auth/ethereum'
import { Logo } from '../../components/layout/Logo'
import { Alert, Button, Icon } from '../../components/ui'

const stepLabel = {
  idle: 'Connect wallet & sign in',
  connecting: 'Waiting for wallet connection…',
  'requesting-nonce': 'Requesting sign-in challenge…',
  signing: 'Confirm the signature in your wallet…',
  verifying: 'Verifying signature…',
} as const

export function SignInPage() {
  const { signIn, step, error, notice } = useAuth()
  const hasWallet = Boolean(getProvider())
  const busy = step !== 'idle'

  return (
    <main id="main" className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <a href="#sign-in" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-ink">
        Skip to main content
      </a>
      <section className="relative hidden flex-col justify-between overflow-hidden bg-navy p-12 text-white lg:flex">
        <Logo inverted />
        <div className="relative max-w-lg">
          <h1 className="text-3xl leading-tight font-semibold text-white">Funding commitments for the open-source supply chain.</h1>
          <p className="mt-4 text-[15px] leading-relaxed text-white/70">
            Register the projects you maintain, map their dependencies and agree in advance who funds a migration when an upstream release, vulnerability or abandonment forces one.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-white/80">
            {[
              'WHEN / IF / THEN commitments evaluated by the server',
              'Explainable dependency risk scores',
              'Read-only what-if simulations of upstream incidents',
            ].map((t) => (
              <li key={t} className="flex items-center gap-2.5">
                <span className="grid size-5 place-items-center rounded-full bg-teal-600/90">
                  <Icon name="check" size={12} />
                </span>
                {t}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-white/70">Signing in proves wallet ownership only. It never sends a transaction or costs gas.</p>
      </section>

      <section id="sign-in" tabIndex={-1} aria-label="Sign in" className="flex items-center justify-center bg-surface px-6 py-12 focus:outline-none">
        <div className="w-full max-w-sm">
          <div className="lg:hidden">
            <Logo />
          </div>
          <h2 className="mt-8 text-xl font-semibold text-ink lg:mt-0">Sign in to NEXORA</h2>
          <p className="mt-1.5 text-sm text-ink-muted">
            Connect an Ethereum wallet and sign a one-time message from the server. Your role comes from the server, not from this page.
          </p>

          <div className="mt-6 space-y-3">
            {notice ? <Alert tone="info">{notice}</Alert> : null}
            {error ? (
              <Alert tone="danger" title="Sign-in failed">
                {error}
              </Alert>
            ) : null}
            {!hasWallet ? (
              <Alert tone="warning" title="No wallet detected">
                Install the{' '}
                <a className="font-medium text-primary-700 underline" href="https://metamask.io/download/" target="_blank" rel="noreferrer noopener">
                  MetaMask extension
                </a>{' '}
                and reload this page.
              </Alert>
            ) : null}
            <Button className="w-full" icon="wallet" onClick={() => void signIn()} loading={busy} disabled={!hasWallet}>
              {stepLabel[step]}
            </Button>
          </div>

          <ol className="mt-8 space-y-2.5 border-t border-line pt-6 text-[13px] text-ink-muted">
            {['Connect your wallet', 'Receive a one-time challenge bound to this site', 'Sign it in your wallet', 'The server verifies the signature and starts a session'].map((t, i) => (
              <li key={t} className="flex gap-2.5">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary-50 text-[11px] font-semibold text-primary-700">{i + 1}</span>
                {t}
              </li>
            ))}
          </ol>
        </div>
      </section>
    </main>
  )
}
