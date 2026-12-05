import type { ComponentType } from 'react'
import { createBrowserRouter, Outlet } from 'react-router-dom'
import { AppShell } from '../components/layout/AppShell'
import { FullPageSpinner, RequireAuth } from './RequireAuth'
import { RouteError } from './RouteError'

/**
 * Each screen is its own chunk, loaded when its route is first visited
 * (React Flow, the largest dependency, ships only with the graph screen).
 */
function page<M>(load: () => Promise<M>, pick: (m: M) => ComponentType) {
  return { lazy: async () => ({ Component: pick(await load()) }) }
}

export const router = createBrowserRouter([
  {
    element: (
      <RequireAuth>
        <Outlet />
      </RequireAuth>
    ),
    hydrateFallbackElement: <FullPageSpinner label="Loading" />,
    children: [
      {
        element: <AppShell />,
        errorElement: <RouteError />,
        children: [
          {
            errorElement: <RouteError />,
            children: [
              { index: true, ...page(() => import('../features/dashboard/DashboardPage'), (m) => m.DashboardPage) },
              { path: 'demo', ...page(() => import('../features/demo/DemoPage'), (m) => m.DemoPage) },
              { path: 'projects', ...page(() => import('../features/projects/ProjectsPage'), (m) => m.ProjectsPage) },
              { path: 'projects/:id', ...page(() => import('../features/projects/ProjectDetailPage'), (m) => m.ProjectDetailPage) },
              { path: 'graph', ...page(() => import('../features/graph/GraphPage'), (m) => m.default) },
              { path: 'commitments', ...page(() => import('../features/commitments/CommitmentsPage'), (m) => m.CommitmentsPage) },
              { path: 'commitments/new', ...page(() => import('../features/commitments/CommitmentEditorPage'), (m) => m.CommitmentEditorPage) },
              { path: 'commitments/:id', ...page(() => import('../features/commitments/CommitmentDetailPage'), (m) => m.CommitmentDetailPage) },
              { path: 'commitments/:id/journey', ...page(() => import('../features/journey/JourneyPage'), (m) => m.JourneyPage) },
              { path: 'commitments/:id/edit', ...page(() => import('../features/commitments/CommitmentEditorPage'), (m) => m.CommitmentEditorPage) },
              { path: 'risk', ...page(() => import('../features/risk/RiskPage'), (m) => m.RiskPage) },
              { path: 'simulator', ...page(() => import('../features/simulator/SimulatorPage'), (m) => m.SimulatorPage) },
              { path: 'events', ...page(() => import('../features/events/EventsPage'), (m) => m.EventsPage) },
              { path: 'events/:id', ...page(() => import('../features/events/EventDetailPage'), (m) => m.EventDetailPage) },
              { path: 'migrations', ...page(() => import('../features/migrations/MigrationsPage'), (m) => m.MigrationsPage) },
              { path: 'migrations/:id', ...page(() => import('../features/migrations/MigrationDetailPage'), (m) => m.MigrationDetailPage) },
              { path: 'reviews', ...page(() => import('../features/migrations/ReviewsPage'), (m) => m.ReviewsPage) },
              { path: 'executions', ...page(() => import('../features/executions/ExecutionsPage'), (m) => m.ExecutionsPage) },
              { path: 'executions/:id', ...page(() => import('../features/executions/ExecutionDetailPage'), (m) => m.ExecutionDetailPage) },
              { path: 'notifications', ...page(() => import('../features/notifications/NotificationsPage'), (m) => m.NotificationsPage) },
              { path: '*', ...page(() => import('../features/NotFoundPage'), (m) => m.NotFoundPage) },
            ],
          },
        ],
      },
    ],
  },
])
