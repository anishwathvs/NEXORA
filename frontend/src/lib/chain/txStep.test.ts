import { describe, expect, it } from 'vitest'
import { txStep } from './txStep'

describe('txStep', () => {
  it('walks Pending → Submitted → Confirmed and never confirms on its own', () => {
    expect(txStep({ phase: 'idle' })).toBeNull()
    expect(txStep({ phase: 'wallet' })).toBe('Pending')
    expect(txStep({ phase: 'pending', hash: '0x1' })).toBe('Submitted')
    // Mined is not confirmed until NEXORA recorded it from a final block.
    expect(txStep({ phase: 'mined', hash: '0x1', blockNumber: 5 })).toBe('Submitted')
    expect(txStep({ phase: 'mined', hash: '0x1', blockNumber: 5 }, true)).toBe('Confirmed')
    // A pending transaction cannot be marked confirmed by the caller.
    expect(txStep({ phase: 'pending', hash: '0x1' }, true)).toBe('Submitted')
    expect(txStep({ phase: 'failed', error: 'reverted' }, true)).toBe('Failed')
  })
})
