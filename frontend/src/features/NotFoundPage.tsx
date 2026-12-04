import { ButtonLink, EmptyState, PageHeader } from '../components/ui'
import { useDocumentTitle } from '../lib/hooks'

export function NotFoundPage() {
  useDocumentTitle('Page not found')
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState headingLevel={2}
        icon="search"
        title="Nothing at this address"
        description="This address does not match any NEXORA screen."
        action={<ButtonLink to="/">Go to dashboard</ButtonLink>}
      />
    </>
  )
}
