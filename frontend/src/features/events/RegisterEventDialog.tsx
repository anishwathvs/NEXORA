import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { MutationError } from '../../components/MutationError'
import { Alert, Button, Checkbox, Dialog, Field, Input, Select, Textarea } from '../../components/ui'
import { ApiError } from '../../lib/api/client'
import { eventsApi, type RegisterEventBody } from '../../lib/api/events'
import { queryKeys } from '../../lib/api/queryKeys'
import type { Severity } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { useProjectOptions } from '../../lib/hooks'

const MANUAL_EVENT_TYPES: { value: RegisterEventBody['type']; label: string }[] = [
  { value: 'RELEASE', label: 'Release' },
  { value: 'BREAKING_CHANGE', label: 'Breaking change' },
  { value: 'SECURITY_ADVISORY', label: 'Security advisory' },
  { value: 'DEPRECATION', label: 'Deprecation' },
  { value: 'MAINTAINER_ABANDONMENT', label: 'Maintainer abandonment' },
]
const SEVERITIES: Severity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']

/**
 * Event registration by a maintainer. Without "Verify against GitHub" the
 * event is MANUAL and labelled "Manually registered" everywhere. With it (only
 * offered for a github.com source URL) the event is recorded as GITHUB; the
 * server then fetches the release or advisory from GitHub and marks it
 * verified only if it matches. The client's claim is never trusted.
 */
export function RegisterEventDialog({ open, onClose, projectId }: { open: boolean; onClose: () => void; projectId?: string }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { user } = useAuth()
  const projects = useProjectOptions()
  const [f, setF] = useState({
    projectId: projectId ?? '',
    type: 'BREAKING_CHANGE' as RegisterEventBody['type'],
    severity: 'HIGH' as Severity,
    title: '',
    description: '',
    version: '',
    previousVersion: '',
    sourceUrl: '',
    externalId: '',
    affectedRange: '',
    fromGithub: false,
    simulated: false,
    process: true,
  })
  const [err, setErr] = useState<string | null>(null)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))
  // Only a GitHub URL can be checked against GitHub; the server does the check.
  const githubUrl = /^https:\/\/github\.com\//i.test(f.sourceUrl.trim())
  const fromGithub = githubUrl && f.fromGithub && !f.simulated

  const register = useMutation({
    mutationFn: (body: RegisterEventBody) => eventsApi.register(body),
    onSuccess: async (e) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.events.all }),
        qc.invalidateQueries({ queryKey: queryKeys.commitments.all }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
        qc.invalidateQueries({ queryKey: queryKeys.risk.all }),
        qc.invalidateQueries({ queryKey: queryKeys.notifications.all }),
      ])
      onClose()
      navigate(`/events/${e.id}`)
    },
  })

  const mine = new Set(user?.maintainerships.map((m) => m.project.id))
  const options = (projects.data?.items ?? []).filter((p) => user?.role === 'ADMIN' || mine.has(p.id))
  const versioned = f.type === 'RELEASE' || f.type === 'BREAKING_CHANGE'
  const duplicateId = register.error instanceof ApiError && register.error.isConflict ? (register.error.body.existingEventId as string | undefined) : undefined

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!f.projectId) return setErr('Choose the project the event belongs to.')
    if (f.title.trim().length < 3) return setErr('The title needs at least 3 characters.')
    if (f.sourceUrl.trim() && !/^https:\/\//.test(f.sourceUrl.trim())) return setErr('The source URL must start with https://')
    setErr(null)
    const opt = (s: string) => s.trim() || undefined
    register.mutate({
      projectId: f.projectId,
      type: f.type,
      severity: f.severity,
      title: f.title.trim(),
      description: opt(f.description),
      version: versioned ? opt(f.version) : undefined,
      previousVersion: versioned ? opt(f.previousVersion) : undefined,
      sourceUrl: opt(f.sourceUrl),
      externalId: opt(f.externalId),
      affectedRange: f.type === 'SECURITY_ADVISORY' ? opt(f.affectedRange) : undefined,
      source: f.simulated ? 'SIMULATED' : fromGithub ? 'GITHUB' : 'MANUAL',
      process: f.process,
    })
  }

  return (
    <Dialog open={open} onClose={onClose} title="Register event" width="max-w-2xl">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {f.simulated ? (
          <Alert tone="warning" title="Simulated demonstration event">
            This creates an event that did not happen, for a reproducible demonstration. It is labelled "Simulated (demo)" everywhere, is never verified and never settles on-chain automatically; processing it can still trigger commitments off-chain.
          </Alert>
        ) : fromGithub ? (
          <Alert tone="info" title="GitHub event, verified by the server">
            NEXORA fetches the release or advisory at the source URL from GitHub and checks that it belongs to the project's repository and matches the versions or severity below. Until that check passes the event is shown as unverified, and only a verified event can trigger an on-chain settlement.
          </Alert>
        ) : (
          <Alert tone="warning" title="Manually registered event">
            This records an event declared by you, not one received from GitHub. It is labelled as manually registered wherever it appears, and processing it can trigger real commitments.
          </Alert>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Project" required hint="Only maintainers can register events for a project.">
            {(p) => (
              <Select {...p} value={f.projectId} onChange={(e) => set('projectId', e.target.value)}>
                <option value="">Select…</option>
                {options.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Type" required>
            {(p) => (
              <Select {...p} value={f.type} onChange={(e) => set('type', e.target.value as RegisterEventBody['type'])}>
                {MANUAL_EVENT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
          <Field label="Title" required>
            {(p) => <Input {...p} value={f.title} onChange={(e) => set('title', e.target.value)} maxLength={200} placeholder="core 2.0.0 removes the legacy API" />}
          </Field>
          <Field label="Severity" required>
            {(p) => (
              <Select {...p} value={f.severity} onChange={(e) => set('severity', e.target.value as Severity)}>
                {SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {s.charAt(0) + s.slice(1).toLowerCase()}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {versioned ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Previous version">{(p) => <Input {...p} value={f.previousVersion} onChange={(e) => set('previousVersion', e.target.value)} placeholder="1.9.3" />}</Field>
            <Field label="New version">{(p) => <Input {...p} value={f.version} onChange={(e) => set('version', e.target.value)} placeholder="2.0.0" />}</Field>
          </div>
        ) : null}
        {f.type === 'SECURITY_ADVISORY' ? (
          <Field label="Vulnerable versions" hint={'Semver range, e.g. "<1.9.1". Dependents whose range does not overlap it are reported as not affected.'}>
            {(p) => <Input {...p} value={f.affectedRange} onChange={(e) => set('affectedRange', e.target.value)} maxLength={200} placeholder="<1.9.1" />}
          </Field>
        ) : null}
        <Field label="Description">{(p) => <Textarea {...p} value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={5000} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Source URL">{(p) => <Input {...p} value={f.sourceUrl} onChange={(e) => set('sourceUrl', e.target.value)} placeholder="https://github.com/…/releases/tag/v2.0.0" />}</Field>
          <Field label="External id" hint="Used to detect duplicates.">
            {(p) => <Input {...p} value={f.externalId} onChange={(e) => set('externalId', e.target.value)} placeholder="GHSA-xxxx or release id" />}
          </Field>
        </div>
        <Checkbox
          label="Simulated demonstration event"
          description="Label this event as a simulation that did not happen."
          checked={f.simulated}
          onChange={(c) => set('simulated', c)}
        />
        {githubUrl && !f.simulated ? (
          <Checkbox
            label="Verify against GitHub"
            description="Record this as a GitHub event. The server confirms the release or advisory with the GitHub API before it counts as verified."
            checked={f.fromGithub}
            onChange={(c) => set('fromGithub', c)}
          />
        ) : null}
        <Checkbox
          label="Process immediately"
          description="Evaluate active commitments on this project now. You can also process it later from the event page."
          checked={f.process}
          onChange={(c) => set('process', c)}
        />
        {err ? <Alert tone="danger">{err}</Alert> : null}
        <MutationError error={register.error} />
        {duplicateId ? (
          <p className="text-[13px]">
            <Link className="text-primary-700 underline" to={`/events/${duplicateId}`} onClick={onClose}>
              Open the existing event
            </Link>
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={register.isPending}>
            {f.process ? 'Register & process' : 'Register event'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
