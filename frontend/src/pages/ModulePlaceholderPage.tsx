import type { AppModule } from '../app/modules'
import { Badge, EmptyState, Icon, PageHeader } from '../components/ui'

/** Rendered for modules whose features are scheduled for a later phase. */
export function ModulePlaceholderPage({ module }: { module: AppModule }) {
  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow={module.group}
        title={module.label}
        description={module.description}
        actions={<Badge tone="warning">Not yet implemented</Badge>}
      />
      <EmptyState
        icon={<Icon name={module.icon} size={22} />}
        title={`${module.label} is not available yet`}
        description="The route and navigation for this module are in place. Its features will be built in an upcoming phase."
      />
    </div>
  )
}
