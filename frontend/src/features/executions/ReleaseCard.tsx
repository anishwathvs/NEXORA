import { useQuery, useQueryClient } from '@tanstack/react-query'
import { TxStatus } from '../../components/chain/TxStatus'
import { QueryView } from '../../components/QueryView'
import { Alert, Button, Card, CardBody, CardHeader, LoadingRows } from '../../components/ui'
import { chainApi } from '../../lib/api/chain'
import { queryKeys } from '../../lib/api/queryKeys'
import type { ExecutionDetail } from '../../lib/api/types'
import { EscrowManagerAbi } from '../../lib/chain/abi.generated'
import { useWallet } from '../../lib/chain/context'
import { useWalletTx } from '../../lib/chain/useWalletTx'
import { shortAddress } from '../../lib/format'

/**
 * Submits EscrowManager.release with the approvers' stored EIP-712
 * signatures. Anyone may submit: the contract checks the signatures, and the
 * backend relayer submits the same call on its own when it is configured.
 * The execution becomes CONFIRMED only when the listener sees FundsReleased
 * in a final block.
 */
export function ReleaseCard({ x }: { x: ExecutionDetail }) {
  const wallet = useWallet()
  const qc = useQueryClient()
  const pkg = useQuery({
    queryKey: queryKeys.chain.releasePackage(x.id),
    queryFn: () => chainApi.releasePackage(x.id),
    refetchInterval: 15_000,
  })
  const tx = useWalletTx(() => {
    // The listener needs final blocks; poll the execution for a while.
    for (const delay of [5_000, 15_000, 30_000, 60_000])
      setTimeout(() => void qc.invalidateQueries({ queryKey: queryKeys.executions.all }), delay)
  })
  return (
    <Card>
      <CardHeader title="On-chain release" description={`EscrowManager.release of milestone ${x.milestoneIndex + 1} with its approvers' signatures`} />
      <CardBody className="space-y-3 text-[13px]">
        <QueryView query={pkg} loading={<LoadingRows rows={2} />}>
          {(p) => (
            <>
              <p className="text-ink-muted">
                {p.signatures.length} release signature(s) collected
                {p.signatures.length > 0 ? `: ${p.signatures.map((s) => shortAddress(s.signer)).join(', ')}` : ''}.
              </p>
              {p.blockers.length > 0 ? (
                <Alert tone="warning" title="Not ready to release">
                  <ul className="list-disc pl-4">
                    {p.blockers.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                </Alert>
              ) : null}
              {!wallet.ready ? <Alert tone="warning">{wallet.notReadyReason}</Alert> : null}
              <Button
                icon="executions"
                disabled={!p.ready || !p.call || !wallet.ready || tx.active || tx.state.phase === 'mined'}
                loading={tx.active}
                onClick={() => {
                  if (!p.call) return
                  const a = p.call.args
                  void tx.send({
                    address: p.call.contract,
                    abi: EscrowManagerAbi,
                    fn: 'release',
                    args: [BigInt(a.commitmentId), BigInt(a.milestoneIndex), a.migrationRef, BigInt(a.deadline), a.signers, a.signatures],
                  })
                }}
              >
                Submit release transaction
              </Button>
              <TxStatus state={tx.state} label="Release" confirmed={x.status === 'CONFIRMED' && tx.state.phase === 'mined' && tx.state.hash === x.txHash} />
            </>
          )}
        </QueryView>
      </CardBody>
    </Card>
  )
}
