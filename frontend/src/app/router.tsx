import { createBrowserRouter } from 'react-router-dom'
import { AppShell } from '../components/layout/AppShell'
import { DashboardPage } from '../pages/DashboardPage'
import { ModulePlaceholderPage } from '../pages/ModulePlaceholderPage'
import { NotFoundPage } from '../pages/NotFoundPage'
import { APP_MODULES } from './modules'

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { index: true, element: <DashboardPage /> },
      ...APP_MODULES.filter((m) => m.id !== 'dashboard').map((module) => ({
        path: module.path,
        element: <ModulePlaceholderPage module={module} />,
      })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])
