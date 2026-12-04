import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { WalletContext, type WalletState } from '../../lib/chain/context'
import type { TxPhase } from '../../lib/chain/useWalletTx'
import { TxStatus } from './TxStatus'

const wallet = { chain: null } as unknown as WalletState
const hash = `0x${'ab'.repeat(32)}`

function view(state: TxPhase, confirmed = false) {
  return (
    <WalletContext.Provider value={wallet}>
      <TxStatus state={state} label="Release" confirmed={confirmed} />
    </WalletContext.Provider>
  )
}

describe('TxStatus is announced to screen readers', () => {
  it('keeps one polite live region mounted from idle through every phase', () => {
    const { rerender } = render(view({ phase: 'idle' }))
    const region = screen.getByRole('status')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toBeEmptyDOMElement()

    rerender(view({ phase: 'wallet' }))
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent('Release: confirm the request in your wallet.')

    rerender(view({ phase: 'pending', hash }))
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent('waiting to be included in a block')

    rerender(view({ phase: 'mined', hash, blockNumber: 12 }))
    expect(region).toHaveTextContent('Pending confirmation')

    rerender(view({ phase: 'mined', hash, blockNumber: 12 }, true))
    expect(region).toHaveTextContent('confirmed and recorded by NEXORA (block 12)')
    // Only the wrapper is a live region, so each update is announced once.
    expect(screen.getAllByRole('status')).toHaveLength(1)
  })

  it('announces a failure assertively and names the current step', () => {
    render(view({ phase: 'failed', error: 'user rejected' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Release failed: user rejected')
    expect(screen.getByRole('list', { name: 'Transaction progress' }).querySelector('[aria-current="step"]')).toHaveTextContent('Failed')
  })
})
