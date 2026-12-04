import { Link } from 'react-router-dom'
import { EmptyState, Icon } from '../components/ui'

export function NotFoundPage() {
  return (
    <EmptyState icon={<Icon name="close" size={22} />} title="Page not found" description="This route does not exist.">
      <Link to="/" className="text-sm font-medium text-primary-400 hover:text-primary-300">
        Back to dashboard
      </Link>
    </EmptyState>
  )
}
