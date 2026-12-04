import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { EventSourceBadge, ExecutionStatusBadge, FundingStatusBadge } from './StatusBadge'

describe('status badges distinguish pending, confirmed and simulated activity', () => {
  it('only calls a commitment funded when the backend says FUNDED', () => {
    render(
      <>
        <FundingStatusBadge value="UNFUNDED" />
        <FundingStatusBadge value="FUNDED" />
      </>,
    )
    expect(screen.getByText('Not funded')).toBeInTheDocument()
    expect(screen.getByText('Funded · confirmed')).toBeInTheDocument()
  })

  it('separates unconfirmed from confirmed settlements', () => {
    render(
      <>
        <ExecutionStatusBadge value="PENDING" />
        <ExecutionStatusBadge value="SUBMITTED" />
        <ExecutionStatusBadge value="CONFIRMED" />
      </>,
    )
    expect(screen.getByText('Pending settlement')).toBeInTheDocument()
    expect(screen.getByText('Submitted · unconfirmed')).toBeInTheDocument()
    expect(screen.getByText('Confirmed on-chain')).toBeInTheDocument()
  })

  it('labels manually registered events', () => {
    render(<EventSourceBadge value="MANUAL" />)
    expect(screen.getByText('Manually registered')).toBeInTheDocument()
  })
})
