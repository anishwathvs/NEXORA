import { useState, type FormEvent } from 'react'
import { MutationError } from '../../components/MutationError'
import { Button, Field, Input, Select, Textarea } from '../../components/ui'
import type { RegisterProjectBody, UpdateProjectBody } from '../../lib/api/projects'
import type { Ecosystem, Project } from '../../lib/api/types'
import { ECOSYSTEMS } from './constants'
import { focusFirstInvalid } from '../../lib/focus'

const GITHUB_URL = /^https:\/\/(www\.)?github\.com\/[^/\s]+\/[^/\s]+\/?$/i
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

interface Values {
  repositoryUrl: string
  name: string
  description: string
  ecosystem: Ecosystem
  packageName: string
  homepageUrl: string
  payoutAddress: string
}

function initial(p?: Project): Values {
  return {
    repositoryUrl: p?.repositoryUrl ?? '',
    name: p?.name ?? '',
    description: p?.description ?? '',
    ecosystem: p?.ecosystem ?? 'OTHER',
    packageName: p?.packageName ?? '',
    homepageUrl: p?.homepageUrl ?? '',
    payoutAddress: p?.payoutAddress ?? '',
  }
}

/** Register (no project) or edit (with project). Quick client checks; the server validates everything. */
export function ProjectForm({
  project,
  submitting,
  error,
  onSubmit,
  onCancel,
}: {
  project?: Project
  submitting: boolean
  error: unknown
  onSubmit: (body: RegisterProjectBody | UpdateProjectBody) => void
  onCancel: () => void
}) {
  const [v, setV] = useState<Values>(() => initial(project))
  const [errors, setErrors] = useState<Partial<Record<keyof Values, string>>>({})
  const set = <K extends keyof Values>(k: K, value: Values[K]) => setV((x) => ({ ...x, [k]: value }))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const next: typeof errors = {}
    if (!project && !GITHUB_URL.test(v.repositoryUrl.trim())) next.repositoryUrl = 'Use a GitHub repository URL: https://github.com/owner/repo'
    if (v.payoutAddress.trim() && !ADDRESS.test(v.payoutAddress.trim())) next.payoutAddress = 'Enter a 0x-prefixed 40-character address'
    if (v.homepageUrl.trim() && !/^https?:\/\//.test(v.homepageUrl.trim())) next.homepageUrl = 'Must start with http:// or https://'
    if (project && !v.name.trim()) next.name = 'Name is required'
    setErrors(next)
    if (Object.keys(next).length > 0) return focusFirstInvalid(e.currentTarget as HTMLFormElement)

    const trim = (s: string) => s.trim()
    if (project) {
      onSubmit({
        name: trim(v.name),
        description: trim(v.description) || null,
        ecosystem: v.ecosystem,
        packageName: trim(v.packageName) || null,
        homepageUrl: trim(v.homepageUrl) || null,
        payoutAddress: trim(v.payoutAddress) || null,
      } satisfies UpdateProjectBody)
    } else {
      onSubmit({
        repositoryUrl: trim(v.repositoryUrl),
        name: trim(v.name) || undefined,
        description: trim(v.description) || undefined,
        ecosystem: v.ecosystem,
        packageName: trim(v.packageName) || undefined,
        homepageUrl: trim(v.homepageUrl) || undefined,
        payoutAddress: trim(v.payoutAddress) || undefined,
      } satisfies RegisterProjectBody)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {!project ? (
        <Field label="GitHub repository URL" required error={errors.repositoryUrl} hint="You become the project owner.">
          {(p) => <Input {...p} value={v.repositoryUrl} onChange={(e) => set('repositoryUrl', e.target.value)} placeholder="https://github.com/owner/repo" autoFocus />}
        </Field>
      ) : null}
      <Field label="Name" required={Boolean(project)} error={errors.name} hint={project ? undefined : 'Defaults to the repository name.'}>
        {(p) => <Input {...p} value={v.name} onChange={(e) => set('name', e.target.value)} maxLength={100} />}
      </Field>
      <Field label="Description">
        {(p) => <Textarea {...p} value={v.description} onChange={(e) => set('description', e.target.value)} maxLength={1000} />}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Ecosystem">
          {(p) => (
            <Select {...p} value={v.ecosystem} onChange={(e) => set('ecosystem', e.target.value as Ecosystem)}>
              {ECOSYSTEMS.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Package name">
          {(p) => <Input {...p} value={v.packageName} onChange={(e) => set('packageName', e.target.value)} placeholder="@scope/package" />}
        </Field>
      </div>
      <Field label="Homepage URL" error={errors.homepageUrl}>
        {(p) => <Input {...p} value={v.homepageUrl} onChange={(e) => set('homepageUrl', e.target.value)} placeholder="https://" />}
      </Field>
      <Field label="Payout address" error={errors.payoutAddress} hint="Receives migration funding when this project is the downstream party.">
        {(p) => <Input {...p} className="font-mono" value={v.payoutAddress} onChange={(e) => set('payoutAddress', e.target.value)} placeholder="0x…" />}
      </Field>
      <MutationError error={error} />
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" loading={submitting}>
          {project ? 'Save changes' : 'Register project'}
        </Button>
      </div>
    </form>
  )
}
