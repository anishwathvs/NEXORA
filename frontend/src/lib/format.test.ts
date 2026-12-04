import { describe, expect, it } from 'vitest'
import { displayUser, formatAmount, humanize, shortAddress, shortHash } from './format'

describe('formatAmount', () => {
  it('groups digits without float rounding', () => {
    expect(formatAmount('12345678901234567890.5', 'USDC')).toBe('12,345,678,901,234,567,890.5 USDC')
    expect(formatAmount('1500.000000')).toBe('1,500')
    expect(formatAmount('0.0000001')).toBe('0.0000001')
    expect(formatAmount('2.500000000000000000')).toBe('2.5')
  })

  it('shows a dash for missing values', () => {
    expect(formatAmount(null)).toBe('—')
    expect(formatAmount('')).toBe('—')
  })
})

describe('text helpers', () => {
  it('shortens addresses and hashes', () => {
    expect(shortAddress('0x1234567890abcdef1234567890abcdef12345678')).toBe('0x1234…5678')
    expect(shortHash(`0x${'ab'.repeat(32)}`)).toBe('0xabababab…ababab')
    expect(shortAddress(null)).toBe('—')
  })

  it('humanizes enum values', () => {
    expect(humanize('BREAKING_CHANGE')).toBe('Breaking change')
  })

  it('prefers the display name', () => {
    expect(displayUser({ displayName: 'Ada', walletAddress: '0x1234567890abcdef1234567890abcdef12345678' })).toBe('Ada')
    expect(displayUser({ displayName: null, walletAddress: '0x1234567890abcdef1234567890abcdef12345678' })).toBe('0x1234…5678')
  })
})
