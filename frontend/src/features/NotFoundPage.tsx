import { ButtonLink, EmptyState } from '../components/ui'

export function NotFoundPage() {
  return (
    <EmptyState
      icon="search"
      title="Page not found"
      description="This address does not match any NEXORA screen."
      action={<ButtonLink to="/">Go to dashboard</ButtonLink>}
    />
  )
}
