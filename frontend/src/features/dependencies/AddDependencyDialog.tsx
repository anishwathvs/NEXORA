import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { MutationError } from '../../components/MutationError'
import { Alert, Button, Dialog, Field, Input, Select } from '../../components/ui'
import { dependenciesApi } from '../../lib/api/dependencies'
import { queryKeys } from '../../lib/api/queryKeys'
import type { Dependency, DependencyType } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { useProjectOptions } from '../../lib/hooks'

const TYPES: DependencyType[] = ['RUNTIME', 'DEVELOPMENT', 'PEER', 'BUILD']

/**
 * Declares "downstream depends on upstream". Only maintainers of the
 * downstream project may do this, so the downstream picker lists the user's
 * own projects (admins may pick any).
 */
export function AddDependencyDialog({
  open,
  onClose,
  downstreamProjectId,
  upstreamProjectId,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  downstreamProjectId?: string
  upstreamProjectId?: string
  onCreated?: (d: Dependency) => void
}) {
  const qc = useQueryClient()
  const { user } = useAuth()
  const projects = useProjectOptions()
  const [downstream, setDownstream] = useState(downstreamProjectId ?? '')
  const [upstream, setUpstream] = useState(upstreamProjectId ?? '')
  const [versionRange, setVersionRange] = useState('')
  const [type, setType] = useState<DependencyType>('RUNTIME')
  const [localError, setLocalError] = useState<string | null>(null)

  const create = useMutation({
    mutationFn: dependenciesApi.create,
    onSuccess: async (d) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.dependencies.all }),
        qc.invalidateQueries({ queryKey: queryKeys.projects.all }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
        qc.invalidateQueries({ queryKey: queryKeys.risk.all }),
      ])
      onCreated?.(d)
      close()
    },
  })

  const close = () => {
    create.reset()
    setLocalError(null)
    setVersionRange('')
    if (!downstreamProjectId) setDownstream('')
    if (!upstreamProjectId) setUpstream('')
    onClose()
  }

  const all = projects.data?.items ?? []
  const mineIds = new Set(user?.maintainerships.map((m) => m.project.id))
  const downstreamOptions = user?.role === 'ADMIN' ? all : all.filter((p) => mineIds.has(p.id))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!downstream || !upstream) return setLocalError('Choose both projects.')
    if (downstream === upstream) return setLocalError('A project cannot depend on itself.')
    setLocalError(null)
    create.mutate({ upstreamProjectId: upstream, downstreamProjectId: downstream, versionRange: versionRange.trim() || undefined, dependencyType: type })
  }

  return (
    <Dialog open={open} onClose={close} title="Add dependency" description="Record that a project you maintain depends on an upstream project.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {projects.isSuccess && downstreamOptions.length === 0 ? (
          <Alert tone="warning">You do not maintain any active project. Only maintainers of the dependent project can declare its dependencies.</Alert>
        ) : null}
        <Field label="Dependent project (downstream)" required hint="Must be a project you maintain.">
          {(p) => (
            <Select {...p} value={downstream} onChange={(e) => setDownstream(e.target.value)} disabled={Boolean(downstreamProjectId)}>
              <option value="">Select a project…</option>
              {(downstreamProjectId ? all : downstreamOptions).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} ({x.githubFullName})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Depends on (upstream)" required>
          {(p) => (
            <Select {...p} value={upstream} onChange={(e) => setUpstream(e.target.value)} disabled={Boolean(upstreamProjectId)}>
              <option value="">Select a project…</option>
              {all
                .filter((x) => x.id !== downstream)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({x.githubFullName})
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Version range">{(p) => <Input {...p} value={versionRange} onChange={(e) => setVersionRange(e.target.value)} placeholder="^2.1.0" maxLength={100} />}</Field>
          <Field label="Type">
            {(p) => (
              <Select {...p} value={type} onChange={(e) => setType(e.target.value as DependencyType)}>
                {TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.charAt(0) + t.slice(1).toLowerCase()}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {localError ? <Alert tone="danger">{localError}</Alert> : null}
        <MutationError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending}>
            Add dependency
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
