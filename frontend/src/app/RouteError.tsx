import { useRouteError } from 'react-router-dom'
import { Card, ErrorState } from '../components/ui'

/**
 * Shown when a screen fails to load or render, for example when a code chunk
 * is missing after a new deployment. Retrying reloads the page.
 */
export function RouteError() {
  const error = useRouteError()
  return (
    <Card className="mx-auto mt-10 max-w-xl">
      <ErrorState error={error} onRetry={() => window.location.reload()} />
    </Card>
  )
}
