import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { stubApi } from '../../test/http'
import { RegisterEventDialog } from './RegisterEventDialog'

vi.mock('../../lib/auth/context', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'USER', maintainerships: [{ project: { id: 'p1' } }] } }),
}))

const routes = [
  { method: 'GET', path: '/projects', body: { items: [{ id: 'p1', name: 'Axios' }], total: 1, skip: 0, take: 100 } },
  { method: 'POST', path: '/events', body: { id: 'e1' } },
]

function setup() {
  const api = stubApi(routes)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <RegisterEventDialog open onClose={() => {}} projectId="p1" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return api
}

async function fillAndSubmit(sourceUrl: string, verify: boolean) {
  const user = userEvent.setup()
  await screen.findByRole('option', { name: 'Axios' })
  await user.type(screen.getByRole('textbox', { name: /Title/ }), 'Axios v2')
  await user.type(screen.getByRole('textbox', { name: 'Source URL' }), sourceUrl)
  if (verify) await user.click(screen.getByRole('checkbox', { name: /Verify against GitHub/ }))
  await user.click(screen.getByRole('button', { name: 'Register & process' }))
}

const posted = (calls: ReturnType<typeof stubApi>['calls']) => calls.find((c) => c.method === 'POST')?.body as Record<string, unknown>

describe('RegisterEventDialog', () => {
  beforeAll(() => {
    // jsdom does not implement <dialog> modality.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false
    }
  })
  afterEach(() => vi.unstubAllGlobals())

  it('records a GitHub event only when the user opts in for a github.com URL', async () => {
    const { calls } = setup()
    await fillAndSubmit('https://github.com/axios/axios/releases/tag/v2.0.0', true)
    await waitFor(() => expect(posted(calls)).toMatchObject({ source: 'GITHUB', sourceUrl: 'https://github.com/axios/axios/releases/tag/v2.0.0' }))
    expect(screen.getByText('GitHub event, verified by the server')).toBeInTheDocument()
  })

  it('keeps the event manual without the opt-in', async () => {
    const { calls } = setup()
    await fillAndSubmit('https://github.com/axios/axios/releases/tag/v2.0.0', false)
    await waitFor(() => expect(posted(calls)).toMatchObject({ source: 'MANUAL' }))
  })

  it('does not offer GitHub verification for other hosts', async () => {
    const { calls } = setup()
    await fillAndSubmit('https://example.com/release', false)
    expect(screen.queryByRole('checkbox', { name: /Verify against GitHub/ })).not.toBeInTheDocument()
    await waitFor(() => expect(posted(calls)).toMatchObject({ source: 'MANUAL' }))
  })
})
