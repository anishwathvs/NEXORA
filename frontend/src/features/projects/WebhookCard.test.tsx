import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { stubApi } from '../../test/http'
import { WebhookCard } from './WebhookCard'

const settings = (secret: string, secretVersion: number) => ({
  enabled: true,
  path: '/api/webhooks/github',
  contentType: 'application/json',
  events: ['release', 'repository_advisory'],
  secret,
  secretVersion,
  deliveries: [],
})

function setup() {
  const api = stubApi([
    { method: 'GET', path: '/projects/p1/webhook', body: settings('a'.repeat(64), 1) },
    { method: 'POST', path: '/projects/p1/webhook/rotate-secret', body: settings('b'.repeat(64), 2) },
  ])
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <WebhookCard projectId="p1" repository="acme/core" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return api
}

describe('WebhookCard', () => {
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

  it('hides the secret until asked', async () => {
    setup()
    await screen.findByRole('button', { name: 'Show secret' })
    expect(screen.queryByText('a'.repeat(64))).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show secret' }))
    expect(screen.getByText('a'.repeat(64))).toBeInTheDocument()
  })

  it('rotates the secret only after confirmation and says the old one stopped working', async () => {
    const user = userEvent.setup()
    const { calls } = setup()
    await user.click(await screen.findByRole('button', { name: 'Rotate secret' }))
    const dialog = screen.getByRole('dialog', { name: 'Rotate the webhook secret?' })
    expect(calls.some((c) => c.method === 'POST')).toBe(false)

    await user.click(within(dialog).getByRole('button', { name: 'Rotate secret' }))
    expect(await screen.findByText('b'.repeat(64))).toBeInTheDocument()
    expect(screen.getByText('New secret issued')).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual(['/api/projects/p1/webhook/rotate-secret'])
  })
})
