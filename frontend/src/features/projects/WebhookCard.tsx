import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { QueryView } from '../../components/QueryView'
import { Alert, Badge, Button, Card, CardBody, CardHeader, DescriptionList, LoadingRows } from '../../components/ui'
import { projectsApi } from '../../lib/api/projects'
import { queryKeys } from '../../lib/api/queryKeys'
import { formatDateTime } from '../../lib/format'

const STATUS_TONE = { PROCESSED: 'success', IGNORED: 'outline', FAILED: 'danger' } as const

/**
 * GitHub webhook set-up for a project's repository, with recent deliveries.
 * Shown to the project's maintainers only (the server refuses others): it
 * contains the repository's webhook secret.
 */
export function WebhookCard({ projectId, repository }: { projectId: string; repository: string }) {
  const [reveal, setReveal] = useState(false)
  const [confirmRotate, setConfirmRotate] = useState(false)
  const [rotated, setRotated] = useState(false)
  const qc = useQueryClient()
  const q = useQuery({ queryKey: queryKeys.projects.webhook(projectId), queryFn: () => projectsApi.webhook(projectId) })
  const rotate = useMutation({
    mutationFn: () => projectsApi.rotateWebhookSecret(projectId),
    onSuccess: (settings) => {
      qc.setQueryData(queryKeys.projects.webhook(projectId), settings)
      setConfirmRotate(false)
      setRotated(true)
      setReveal(true)
    },
  })
  return (
    <Card>
      <CardHeader title="GitHub event adapter" description="Releases and security advisories from GitHub, delivered automatically" />
      <QueryView query={q} loading={<LoadingRows rows={2} label="Loading webhook settings" />}>
        {(w) =>
          !w.enabled ? (
            <CardBody>
              <Alert tone="warning" title="Webhooks are not configured on this server">
                The operator has not set GITHUB_WEBHOOK_SECRET, so NEXORA does not accept GitHub webhooks. Register events manually or with a GitHub URL instead.
              </Alert>
            </CardBody>
          ) : (
            <CardBody className="space-y-4">
              <p className="text-[13px] text-ink-muted">
                In {repository} on GitHub, open Settings → Webhooks → Add webhook and enter these values. Deliveries without this secret's signature are rejected.
              </p>
              <DescriptionList
                columns={1}
                items={[
                  { label: 'Payload URL', value: <code className="font-mono text-[12px] break-all">{`${window.location.origin}${w.path}`}</code> },
                  { label: 'Content type', value: <code className="font-mono text-[12px]">{w.contentType}</code> },
                  { label: 'Events', value: `Let me select individual events: ${w.events.map((e) => (e === 'release' ? 'Releases' : 'Repository advisories')).join(', ')}` },
                  {
                    label: 'Secret',
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-[12px] break-all">{reveal ? w.secret : '•'.repeat(24)}</code>
                        <Button size="sm" variant="secondary" onClick={() => setReveal((r) => !r)} aria-pressed={reveal}>
                          {reveal ? 'Hide secret' : 'Show secret'}
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setConfirmRotate(true)}>
                          Rotate secret
                        </Button>
                      </span>
                    ),
                  },
                ]}
              />
              {rotated ? (
                <Alert tone="warning" title="New secret issued">
                  The previous secret no longer works. Paste the new secret into the webhook settings of {repository} on GitHub, or its deliveries will be rejected.
                </Alert>
              ) : null}
              <ConfirmDialog
                open={confirmRotate}
                title="Rotate the webhook secret?"
                confirmLabel="Rotate secret"
                danger
                pending={rotate.isPending}
                error={rotate.error}
                onConfirm={() => rotate.mutate()}
                onClose={() => setConfirmRotate(false)}
              >
                <p>
                  NEXORA will issue a new secret for {repository} and reject deliveries signed with the current one straight away. Do this if the secret may have leaked, then update the webhook on GitHub. Other projects are not affected.
                </p>
              </ConfirmDialog>
              <div>
                <h3 className="mb-2 text-[13px] font-semibold text-ink">Recent deliveries</h3>
                {w.deliveries.length === 0 ? (
                  <p className="text-[13px] text-ink-muted">No signed delivery received yet.</p>
                ) : (
                  <ul className="divide-y divide-line rounded-lg border border-line">
                    {w.deliveries.map((d) => (
                      <li key={d.deliveryId} className="px-3.5 py-2.5 text-[13px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-ink">
                            {d.eventName}
                            {d.action ? ` · ${d.action}` : ''}
                          </span>
                          <Badge tone={STATUS_TONE[d.status]}>{d.status === 'PROCESSED' ? 'Processed' : d.status === 'IGNORED' ? 'Ignored' : 'Failed'}</Badge>
                        </div>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          {formatDateTime(d.receivedAt)}
                          {d.attempts > 1 ? ` · ${d.attempts} attempts` : ''} · delivery <span className="font-mono">{d.deliveryId}</span>
                        </p>
                        {d.detail ? <p className="mt-0.5 text-xs text-ink-body">{d.detail}</p> : null}
                        {d.eventId ? (
                          <Link to={`/events/${d.eventId}`} className="text-xs text-primary-700 underline underline-offset-2 hover:decoration-2">
                            Open event
                          </Link>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CardBody>
          )
        }
      </QueryView>
    </Card>
  )
}
