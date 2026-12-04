import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useWallet } from '../../lib/chain/context'
import { useNavigate, useParams } from 'react-router-dom'
import { MutationError } from '../../components/MutationError'
import { QueryView } from '../../components/QueryView'
import {
  Alert,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  EmptyState,
  Field,
  Icon,
  Input,
  PageHeader,
  Select,
  Spinner,
  Textarea,
} from '../../components/ui'
import { commitmentsApi, type CommitmentBody } from '../../lib/api/commitments'
import { dependenciesApi } from '../../lib/api/dependencies'
import { queryKeys } from '../../lib/api/queryKeys'
import type { CommitmentDetail, Severity } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { cn } from '../../lib/cn'
import { useDebounced, useDocumentTitle, useProjectOptions } from '../../lib/hooks'
import { derivedTerms, MAX_MILESTONES, milestoneRowErrors, toMilestoneInputs, type MilestoneRow } from './milestonePlan'
import { PRIMARY_PRESET_IDS, presetFor, SEVERITIES, TRIGGER_PRESETS } from './triggers'
import { focusFirstInvalid } from '../../lib/focus'

interface FormState {
  title: string
  description: string
  sponsorProjectId: string
  upstreamProjectId: string
  downstreamProjectId: string
  presetId: string
  minSeverity: Severity | ''
  requireMajorVersionBump: boolean
  requireFullFunding: boolean
  requiredApprovals: string
  deadlineDays: string
  amount: string
  tokenSymbol: string
  tokenAddress: string
  recipientAddress: string
  /** Split the reward into independently paid milestones. */
  useMilestones: boolean
  milestones: MilestoneRow[]
}

const EMPTY: FormState = {
  title: '',
  description: '',
  sponsorProjectId: '',
  upstreamProjectId: '',
  downstreamProjectId: '',
  presetId: 'breaking-change',
  minSeverity: '',
  requireMajorVersionBump: false,
  requireFullFunding: false,
  requiredApprovals: '1',
  deadlineDays: '30',
  amount: '',
  tokenSymbol: 'USDC',
  tokenAddress: '',
  recipientAddress: '',
  useMilestones: false,
  milestones: [],
}

const NEW_MILESTONE: MilestoneRow = { title: '', amount: '', deadlineDays: '30', requiredApprovals: '1' }

function fromCommitment(c: CommitmentDetail): FormState {
  const preset = presetFor(c.triggerEventType, c.minSeverity)
  return {
    title: c.title,
    description: c.description ?? '',
    sponsorProjectId: c.sponsorProjectId,
    upstreamProjectId: c.upstreamProjectId,
    downstreamProjectId: c.downstreamProjectId,
    presetId: preset.id,
    minSeverity: c.minSeverity ?? '',
    requireMajorVersionBump: c.requireMajorVersionBump,
    requireFullFunding: c.requireFullFunding,
    requiredApprovals: String(c.requiredApprovals),
    deadlineDays: String(c.deadlineDays),
    amount: c.amount.replace(/\.?0+$/, ''),
    tokenSymbol: c.tokenSymbol,
    tokenAddress: c.tokenAddress ?? '',
    recipientAddress: c.recipientAddress ?? '',
    useMilestones: c.milestones.length > 1,
    milestones:
      c.milestones.length > 1
        ? c.milestones.map((m) => ({
            title: m.title,
            amount: m.amount.replace(/\.?0+$/, ''),
            deadlineDays: String(m.deadlineDays),
            requiredApprovals: String(m.requiredApprovals),
          }))
        : [],
  }
}

type FormErrors = Partial<Record<keyof FormState, string>> & { milestoneRows?: Partial<Record<keyof MilestoneRow, string>>[] }

const AMOUNT = /^\d{1,20}(\.\d{1,18})?$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

function localErrors(f: FormState): FormErrors {
  const e: FormErrors = {}
  if (f.title.trim().length < 3) e.title = 'At least 3 characters'
  if (!f.sponsorProjectId) e.sponsorProjectId = 'Choose the sponsoring project'
  if (!f.upstreamProjectId) e.upstreamProjectId = 'Choose the upstream project'
  if (!f.downstreamProjectId) e.downstreamProjectId = 'Choose the downstream project'
  const approvals = Number(f.requiredApprovals)
  if (!Number.isInteger(approvals) || approvals < 1 || approvals > 10) e.requiredApprovals = 'Whole number from 1 to 10'
  const days = Number(f.deadlineDays)
  if (!Number.isInteger(days) || days < 1 || days > 365) e.deadlineDays = 'Whole number from 1 to 365'
  if (!AMOUNT.test(f.amount.trim()) || !/[1-9]/.test(f.amount)) e.amount = 'Positive amount, up to 18 decimals'
  if (!/^[A-Za-z0-9]{1,16}$/.test(f.tokenSymbol.trim())) e.tokenSymbol = '1–16 letters or digits'
  if (f.tokenAddress.trim() && !ADDRESS.test(f.tokenAddress.trim())) e.tokenAddress = '0x-prefixed 40-character address'
  if (f.recipientAddress.trim() && !ADDRESS.test(f.recipientAddress.trim())) e.recipientAddress = '0x-prefixed 40-character address'
  if (f.useMilestones) {
    if (f.milestones.length < 2) e.milestones = 'Add at least two milestones, or turn milestones off'
    const rows = f.milestones.map(milestoneRowErrors)
    if (rows.some((r) => Object.keys(r).length > 0)) e.milestoneRows = rows
  }
  return e
}

/** The form with the plan's derived total, deadline and threshold applied. */
function withPlan(f: FormState): FormState {
  if (!f.useMilestones || f.milestones.length === 0) return f
  const d = derivedTerms(f.milestones)
  return {
    ...f,
    amount: d.amount ?? f.amount,
    deadlineDays: String(d.deadlineDays),
    requiredApprovals: String(d.requiredApprovals),
  }
}

function toBody(f: FormState): CommitmentBody {
  const preset = TRIGGER_PRESETS.find((p) => p.id === f.presetId) ?? TRIGGER_PRESETS[1]
  return {
    title: f.title.trim(),
    description: f.description.trim() || undefined,
    sponsorProjectId: f.sponsorProjectId,
    upstreamProjectId: f.upstreamProjectId,
    downstreamProjectId: f.downstreamProjectId,
    trigger: { eventType: preset.eventType },
    conditions: {
      minSeverity: f.minSeverity || null,
      requireMajorVersionBump: preset.versioned && f.requireMajorVersionBump,
      requireFullFunding: f.requireFullFunding,
      requiredApprovals: Number(f.requiredApprovals),
      deadlineDays: Number(f.deadlineDays),
    },
    action: {
      type: 'FUND_MIGRATION',
      amount: f.amount.trim(),
      tokenSymbol: f.tokenSymbol.trim().toUpperCase(),
      tokenAddress: f.tokenAddress.trim().toLowerCase() || undefined,
      recipientAddress: f.recipientAddress.trim().toLowerCase() || undefined,
    },
    milestones: f.useMilestones ? toMilestoneInputs(f.milestones) : undefined,
  }
}

export function CommitmentEditorPage() {
  const { id } = useParams()
  useDocumentTitle(id ? 'Edit commitment' : 'New commitment')
  const existing = useQuery({ queryKey: queryKeys.commitments.detail(id ?? ''), queryFn: () => commitmentsApi.get(id!), enabled: Boolean(id) })
  if (!id) return <Editor />
  return (
    <QueryView query={existing}>
      {(c) =>
        c.status === 'DRAFT' ? (
          <Editor existing={c} />
        ) : (
          <EmptyState
            icon="lock"
            title="Only draft commitments can be edited"
            description="Once a commitment is active its terms are fixed so every party can rely on them."
            action={<ButtonLink to={`/commitments/${c.id}`}>Back to commitment</ButtonLink>}
          />
        )
      }
    </QueryView>
  )
}

function Editor({ existing }: { existing?: CommitmentDetail }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { user } = useAuth()
  const projects = useProjectOptions()
  const [raw, setForm] = useState<FormState>(() => (existing ? fromCommitment(existing) : EMPTY))
  const form = useMemo(() => withPlan(raw), [raw])
  const { chain } = useWallet()
  const testToken = chain?.enabled ? chain.testToken?.address : undefined
  const [submitted, setSubmitted] = useState(false)
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }))

  const preset = TRIGGER_PRESETS.find((p) => p.id === form.presetId) ?? TRIGGER_PRESETS[1]
  const errors = localErrors(form)
  const complete = Object.keys(errors).length === 0

  // Downstream candidates: projects that declare a dependency on the chosen upstream.
  const depQuery = { projectId: form.upstreamProjectId, direction: 'downstream' as const, take: 100 }
  const dependents = useQuery({
    queryKey: queryKeys.dependencies.list(depQuery),
    queryFn: () => dependenciesApi.list(depQuery),
    enabled: Boolean(form.upstreamProjectId),
  })

  // Server-side dry run (no writes) once the form is complete.
  const body = useMemo(() => (complete ? toBody(form) : null), [complete, form])
  const debouncedBody = useDebounced(body, 450)
  const validation = useQuery({
    queryKey: ['commitments', 'validate', debouncedBody],
    queryFn: () => commitmentsApi.validate(debouncedBody!),
    enabled: Boolean(debouncedBody),
    staleTime: 0,
  })

  const save = useMutation({
    mutationFn: async (b: CommitmentBody) => {
      if (!existing) return commitmentsApi.create(b)
      return commitmentsApi.update(existing.id, {
        title: b.title,
        description: b.description ?? null,
        trigger: b.trigger,
        conditions: b.conditions,
        action: b.action,
        // Turning milestones off collapses the plan back to one milestone.
        milestones:
          b.milestones ??
          (existing.milestones.length > 1
            ? [{ title: 'Full migration', amount: b.action.amount, deadlineDays: b.conditions.deadlineDays, requiredApprovals: b.conditions.requiredApprovals }]
            : undefined),
      })
    },
    onSuccess: async (c) => {
      await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.commitments.all }), qc.invalidateQueries({ queryKey: queryKeys.overview })])
      navigate(`/commitments/${c.id}`)
    },
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setSubmitted(true)
    if (!complete) return focusFirstInvalid(e.currentTarget as HTMLFormElement)
    save.mutate(toBody(form))
  }

  const all = projects.data?.items ?? []
  const mine = new Set(user?.maintainerships.map((m) => m.project.id))
  const sponsorOptions = user?.role === 'ADMIN' ? all : all.filter((p) => mine.has(p.id))
  const show = (k: keyof FormState) => (submitted ? (errors[k] as string | undefined) : undefined)
  const setRow = (i: number, k: keyof MilestoneRow, value: string) =>
    setForm((f) => ({ ...f, milestones: f.milestones.map((m, j) => (j === i ? { ...m, [k]: value } : m)) }))
  const planned = form.useMilestones
  const v = validation.data
  const fresh = Boolean(debouncedBody) && debouncedBody === body
  const locked = Boolean(existing)

  return (
    <form onSubmit={submit} noValidate>
      <PageHeader
        breadcrumbs={[{ label: 'Commitment studio', to: '/commitments' }, { label: existing ? existing.title : 'New commitment' }]}
        title={existing ? 'Edit draft commitment' : 'New commitment'}
        description="Define the trigger, the conditions the server checks, and the funded workflow. New commitments are saved as drafts and only act once activated."
        actions={
          <>
            <Button variant="secondary" onClick={() => navigate(existing ? `/commitments/${existing.id}` : '/commitments')}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending} icon="check">
              {existing ? 'Save draft' : 'Create draft'}
            </Button>
          </>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Agreement" description="Who sponsors the funding, and for which dependency." />
            <CardBody className="space-y-4">
              <Field label="Name" required error={show('title')}>
                {(p) => <Input {...p} value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Fund app migration to core v2" maxLength={140} />}
              </Field>
              <Field label="Description">{(p) => <Textarea {...p} value={form.description} onChange={(e) => set('description', e.target.value)} maxLength={2000} />}</Field>
              <div className="grid gap-4 md:grid-cols-3">
                <Field label="Sponsor project" required error={show('sponsorProjectId')} hint={locked ? 'Fixed after creation' : 'A project you maintain; it pays.'}>
                  {(p) => (
                    <Select {...p} disabled={locked} value={form.sponsorProjectId} onChange={(e) => set('sponsorProjectId', e.target.value)}>
                      <option value="">Select…</option>
                      {(locked ? all : sponsorOptions).map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Upstream project" required error={show('upstreamProjectId')} hint={locked ? 'Fixed after creation' : 'Where the event happens.'}>
                  {(p) => (
                    <Select
                      {...p}
                      disabled={locked}
                      value={form.upstreamProjectId}
                      onChange={(e) => setForm((f) => ({ ...f, upstreamProjectId: e.target.value, downstreamProjectId: '' }))}
                    >
                      <option value="">Select…</option>
                      {all.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field
                  label="Downstream project"
                  required
                  error={show('downstreamProjectId')}
                  hint={locked ? 'Fixed after creation' : form.upstreamProjectId && dependents.data?.items.length === 0 ? 'No project depends on this upstream yet.' : 'Receives the funding.'}
                >
                  {(p) => (
                    <Select {...p} disabled={locked || !form.upstreamProjectId} value={form.downstreamProjectId} onChange={(e) => set('downstreamProjectId', e.target.value)}>
                      <option value="">{form.upstreamProjectId ? 'Select…' : 'Choose upstream first'}</option>
                      {locked && existing
                        ? all
                            .filter((x) => x.id === existing.downstreamProjectId)
                            .map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.name}
                              </option>
                            ))
                        : (dependents.data?.items ?? []).map((d) => (
                            <option key={d.downstreamProject.id} value={d.downstreamProject.id}>
                              {d.downstreamProject.name}
                            </option>
                          ))}
                    </Select>
                  )}
                </Field>
              </div>
              {projects.isSuccess && sponsorOptions.length === 0 && !locked ? (
                <Alert tone="warning">You do not maintain an active project, so you cannot sponsor a commitment yet.</Alert>
              ) : null}
            </CardBody>
          </Card>

          <Clause letter="WHEN" title="Trigger" description="The upstream event that starts the commitment.">
            <div role="radiogroup" aria-label="Trigger" className="grid gap-3 sm:grid-cols-2">
              {TRIGGER_PRESETS.filter((p) => PRIMARY_PRESET_IDS.includes(p.id) || p.id === form.presetId).map((p) => (
                <TriggerOption
                  key={p.id}
                  selected={form.presetId === p.id}
                  label={p.label}
                  description={p.description}
                  onSelect={() =>
                    setForm((f) => ({
                      ...f,
                      presetId: p.id,
                      minSeverity: p.minSeverity ?? '',
                      requireMajorVersionBump: p.versioned ? f.requireMajorVersionBump : false,
                    }))
                  }
                />
              ))}
            </div>
            <details className="mt-3 text-[13px]">
              <summary className="cursor-pointer text-primary-700">More triggers</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {TRIGGER_PRESETS.filter((p) => !PRIMARY_PRESET_IDS.includes(p.id) && p.id !== form.presetId).map((p) => (
                  <TriggerOption key={p.id} selected={false} label={p.label} description={p.description} onSelect={() => setForm((f) => ({ ...f, presetId: p.id, minSeverity: p.minSeverity ?? '', requireMajorVersionBump: false }))} />
                ))}
              </div>
            </details>
          </Clause>

          <Clause letter="IF" title="Conditions" description="Checked by the server when a matching event is processed.">
            <ul className="mb-5 space-y-2 text-[13px]">
              <ConditionRow label="Dependency relationship exists" state={!body ? 'pending' : !fresh || validation.isFetching ? 'checking' : v ? (v.dependencyId ? 'pass' : 'fail') : 'pending'} detail="The downstream project must declare a direct dependency on the upstream project." />
              <ConditionRow label="Commitment eligible" state="info" detail="Only ACTIVE commitments are evaluated, against the event type and the thresholds below." />
              <ConditionRow
                label="Funding requirements satisfied"
                state={form.requireFullFunding ? 'info' : 'off'}
                detail={form.requireFullFunding ? 'The escrow must be fully funded and confirmed on-chain when the event arrives.' : 'Not required: the commitment can trigger before its escrow is funded.'}
              />
            </ul>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Minimum severity" hint="Events below this severity do not trigger.">
                {(p) => (
                  <Select {...p} value={form.minSeverity} onChange={(e) => set('minSeverity', e.target.value as Severity | '')}>
                    <option value="">Any severity</option>
                    {SEVERITIES.map((s) => (
                      <option key={s} value={s}>
                        {s.charAt(0) + s.slice(1).toLowerCase()} or higher
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field
                label="Required approvals"
                required
                error={show('requiredApprovals')}
                hint={planned ? 'Set per milestone below; this is the highest.' : 'Upstream or sponsor maintainers, excluding downstream maintainers.'}
              >
                {(p) => <Input {...p} type="number" min={1} max={10} disabled={planned} value={form.requiredApprovals} onChange={(e) => set('requiredApprovals', e.target.value)} />}
              </Field>
              <Field label="Deadline (days after trigger)" required error={show('deadlineDays')} hint={planned ? 'Set per milestone below; this is the longest.' : undefined}>
                {(p) => <Input {...p} type="number" min={1} max={365} disabled={planned} value={form.deadlineDays} onChange={(e) => set('deadlineDays', e.target.value)} />}
              </Field>
            </div>
            <div className="mt-4 space-y-3">
              {preset.versioned ? (
                <Checkbox
                  label="Require a major version bump"
                  description="The event's version must raise the major version (e.g. 1.9 → 2.0)."
                  checked={form.requireMajorVersionBump}
                  onChange={(c) => set('requireMajorVersionBump', c)}
                />
              ) : null}
              <Checkbox
                label="Require full funding before triggering"
                description="Only deposits confirmed on-chain count: the commitment triggers only once its registered escrow is fully funded."
                checked={form.requireFullFunding}
                onChange={(c) => set('requireFullFunding', c)}
              />
            </div>
          </Clause>

          <Clause letter="THEN" title="Action" description="What happens once the commitment triggers. The workflow is enforced by the server.">
            <ol className="mb-5 grid gap-3 md:grid-cols-3">
              {[
                ['Activate migration task', 'The commitment becomes Triggered and the deadline starts.'],
                ['Notify contributors', 'Maintainers of the downstream project are notified.'],
                ['Start agreed workflow', 'Migration PR → required approvals → settlement of the funds.'],
              ].map(([t, d], i) => (
                <li key={t} className="rounded-lg border border-line bg-surface-muted px-3.5 py-3">
                  <p className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                    <span className="grid size-5 place-items-center rounded-full bg-primary-600 text-[11px] text-white">{i + 1}</span>
                    {t}
                  </p>
                  <p className="mt-1 text-xs text-ink-muted">{d}</p>
                </li>
              ))}
            </ol>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Reward amount" required error={show('amount')} hint={planned ? 'Sum of the milestone allocations.' : undefined}>
                {(p) => <Input {...p} inputMode="decimal" disabled={planned} value={form.amount} onChange={(e) => set('amount', e.target.value)} placeholder="1000" />}
              </Field>
              <Field label="Token" required error={show('tokenSymbol')}>
                {(p) => <Input {...p} value={form.tokenSymbol} onChange={(e) => set('tokenSymbol', e.target.value.toUpperCase())} maxLength={16} />}
              </Field>
              <Field label="Recipient address" error={show('recipientAddress')} hint="Defaults to the downstream payout address.">
                {(p) => <Input {...p} className="font-mono" value={form.recipientAddress} onChange={(e) => set('recipientAddress', e.target.value)} placeholder="0x…" />}
              </Field>
            </div>
            <Field
              label="Token contract"
              error={show('tokenAddress')}
              hint={
                testToken ? (
                  <>
                    ERC-20 the escrow holds; required to register on-chain.{' '}
                    <button type="button" className="font-medium text-primary-700 underline underline-offset-2 hover:decoration-2" onClick={() => set('tokenAddress', testToken)}>
                      Use the {chain?.chainName} test token
                    </button>
                  </>
                ) : (
                  'ERC-20 the escrow holds; required to register on-chain.'
                )
              }
            >
              {(p) => <Input {...p} className="font-mono" value={form.tokenAddress} onChange={(e) => set('tokenAddress', e.target.value)} placeholder="0x…" />}
            </Field>
            <div className="mt-5 space-y-3 border-t border-line pt-4" data-testid="milestone-plan">
              <Checkbox
                label="Pay in milestones"
                description="Each milestone has its own allocation, deadline and approval threshold, is approved and paid on its own, and its unearned allocation is refundable once it expires."
                checked={form.useMilestones}
                onChange={(on) =>
                  setForm((f) => ({
                    ...f,
                    useMilestones: on,
                    milestones:
                      on && f.milestones.length === 0
                        ? [
                            { title: 'Milestone 1', amount: f.amount, deadlineDays: f.deadlineDays, requiredApprovals: f.requiredApprovals },
                            { ...NEW_MILESTONE, title: 'Milestone 2' },
                          ]
                        : f.milestones,
                  }))
                }
              />
              {planned ? (
                <>
                  <ol className="space-y-2">
                    {form.milestones.map((m, i) => {
                      const rowErrors = submitted ? errors.milestoneRows?.[i] : undefined
                      return (
                        <li key={i} className="grid items-start gap-2 rounded-lg border border-line p-3 md:grid-cols-[1.6fr_1fr_0.8fr_0.8fr_auto]">
                          <Field label={`Milestone ${i + 1}`} error={rowErrors?.title}>
                            {(p) => <Input {...p} value={m.title} maxLength={140} onChange={(e) => setRow(i, 'title', e.target.value)} placeholder="Port the API" />}
                          </Field>
                          <Field label="Allocation" error={rowErrors?.amount}>
                            {(p) => <Input {...p} inputMode="decimal" value={m.amount} onChange={(e) => setRow(i, 'amount', e.target.value)} placeholder="500" />}
                          </Field>
                          <Field label="Days" error={rowErrors?.deadlineDays}>
                            {(p) => <Input {...p} type="number" min={1} max={365} value={m.deadlineDays} onChange={(e) => setRow(i, 'deadlineDays', e.target.value)} />}
                          </Field>
                          <Field label="Approvals" error={rowErrors?.requiredApprovals}>
                            {(p) => <Input {...p} type="number" min={1} max={10} value={m.requiredApprovals} onChange={(e) => setRow(i, 'requiredApprovals', e.target.value)} />}
                          </Field>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="mt-6"
                            aria-label={`Remove milestone ${i + 1}`}
                            disabled={form.milestones.length <= 2}
                            onClick={() => setForm((f) => ({ ...f, milestones: f.milestones.filter((_, j) => j !== i) }))}
                          >
                            Remove
                          </Button>
                        </li>
                      )
                    })}
                  </ol>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="plus"
                      disabled={form.milestones.length >= MAX_MILESTONES}
                      onClick={() => setForm((f) => ({ ...f, milestones: [...f.milestones, { ...NEW_MILESTONE, title: `Milestone ${f.milestones.length + 1}` }] }))}
                    >
                      Add milestone
                    </Button>
                    <span className="text-ink-muted">
                      Total {form.amount || '—'} {form.tokenSymbol} · longest deadline {form.deadlineDays} day(s) · up to {form.requiredApprovals} approval(s)
                    </span>
                  </div>
                  {show('milestones') ? <Alert tone="danger">{show('milestones')}</Alert> : null}
                </>
              ) : null}
            </div>
          </Clause>
        </div>

        <aside className="space-y-4 xl:sticky xl:top-24 xl:self-start">
          <Card>
            <CardHeader title="Server check" description="Dry run of POST /commitments/validate. Nothing is saved." />
            <CardBody className="space-y-3 text-[13px]">
              {!body ? (
                <p className="text-ink-muted">Complete the required fields to check the commitment.</p>
              ) : validation.isError ? (
                <MutationError error={validation.error} title="Validation unavailable" />
              ) : !v || !fresh || validation.isFetching ? (
                <p className="flex items-center gap-2 text-ink-muted">
                  <Spinner size={14} /> Checking with the server…
                </p>
              ) : (
                <>
                  {v.valid ? <Alert tone="success" title="Valid">The server accepts these terms.</Alert> : null}
                  {v.errors.length > 0 ? (
                    <Alert tone="danger" title="Must be fixed">
                      <ul>
                        {v.errors.map((m) => (
                          <li key={m}>{m}</li>
                        ))}
                      </ul>
                    </Alert>
                  ) : null}
                  {v.warnings.length > 0 ? (
                    <Alert tone="warning" title="Warnings">
                      <ul>
                        {v.warnings.map((m) => (
                          <li key={m}>{m}</li>
                        ))}
                      </ul>
                    </Alert>
                  ) : null}
                  {v.summary ? (
                    <div className="rounded-lg bg-primary-50 px-3.5 py-3 text-[13px] leading-relaxed text-navy">
                      <p className="mb-1 text-xs font-semibold tracking-wide text-primary-700 uppercase">Summary</p>
                      {v.summary}
                    </div>
                  ) : null}
                </>
              )}
            </CardBody>
          </Card>
          <MutationError error={save.error} />
          {submitted && !complete ? <Alert tone="danger">Some fields need attention.</Alert> : null}
        </aside>
      </div>
    </form>
  )
}

function Clause({ letter, title, description, children }: { letter: string; title: string; description: string; children: ReactNode }) {
  return (
    <Card>
      <div className="flex items-start gap-4 border-b border-line px-5 py-4">
        <span className="rounded-md bg-navy px-2 py-1 font-mono text-xs font-semibold tracking-wider text-white">{letter}</span>
        <div>
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          <p className="text-[13px] text-ink-muted">{description}</p>
        </div>
      </div>
      <CardBody>{children}</CardBody>
    </Card>
  )
}

function TriggerOption({ selected, label, description, onSelect }: { selected: boolean; label: string; description: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'flex items-start gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors',
        selected ? 'border-primary-600 bg-primary-50 ring-1 ring-primary-600' : 'border-line hover:border-line-strong hover:bg-surface-muted',
      )}
    >
      <span className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border', selected ? 'border-primary-600 bg-primary-600' : 'border-line-strong')}>
        {selected ? <span className="size-1.5 rounded-full bg-white" /> : null}
      </span>
      <span>
        <span className="block text-[13px] font-semibold text-ink">{label}</span>
        <span className="block text-xs text-ink-muted">{description}</span>
      </span>
    </button>
  )
}

function ConditionRow({ label, detail, state }: { label: string; detail: string; state: 'pass' | 'fail' | 'checking' | 'pending' | 'info' | 'off' }) {
  const icon = {
    pass: <Icon name="check" size={14} className="text-success-600" />,
    fail: <Icon name="close" size={14} className="text-danger-700" />,
    checking: <Spinner size={12} />,
    pending: <Icon name="dot" size={14} className="text-ink-subtle" />,
    info: <Icon name="info" size={14} className="text-primary-600" />,
    off: <Icon name="dot" size={14} className="text-ink-subtle" />,
  }[state]
  const status = { pass: 'Verified', fail: 'Missing', checking: 'Checking', pending: 'Not checked yet', info: 'Checked at trigger', off: 'Off' }[state]
  return (
    <li className="flex gap-3 rounded-lg border border-line px-3.5 py-2.5">
      <span className="mt-0.5">{icon}</span>
      <span className="flex-1">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-ink">{label}</span>
          <span className="text-xs text-ink-muted">{status}</span>
        </span>
        <span className="block text-xs text-ink-muted">{detail}</span>
      </span>
    </li>
  )
}
