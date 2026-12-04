import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { MutationError } from '../../components/MutationError'
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from '../../components/ui'
import { migrationsApi } from '../../lib/api/migrations'
import { queryKeys } from '../../lib/api/queryKeys'
import type { CommitmentListItem } from '../../lib/api/types'

const PR_URL = /^https:\/\/(www\.)?github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\/?$/i

/** Submit a GitHub PR as migration evidence for a triggered commitment. */
export function SubmitMigrationDialog({ commitment, open, onClose }: { commitment: CommitmentListItem; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [prUrl, setPrUrl] = useState('')
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const repo = commitment.downstreamProject.githubFullName
  // Only an open milestone can take a submission; the first open one is the default.
  const open_ = (commitment.milestones ?? []).filter((m) => m.status === 'OPEN')
  const [milestoneIndex, setMilestoneIndex] = useState<number | undefined>(open_[0]?.index)
  const multi = (commitment.milestones ?? []).length > 1

  const submit = useMutation({
    mutationFn: () => migrationsApi.submit(commitment.id, {
        prUrl: prUrl.trim(),
        title: title.trim() || undefined,
        notes: notes.trim() || undefined,
        milestoneIndex: multi ? milestoneIndex : undefined,
      }),
    onSuccess: async (m) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.migrations.all }),
        qc.invalidateQueries({ queryKey: queryKeys.commitments.all }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
      ])
      onClose()
      navigate(`/migrations/${m.id}`)
    },
  })

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!PR_URL.test(prUrl.trim())) return setLocalError(`Enter a pull request URL such as https://github.com/${repo}/pull/123`)
    setLocalError(null)
    submit.mutate()
  }

  return (
    <Dialog open={open} onClose={onClose} title="Submit migration PR" description={`For “${commitment.title}”`}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Alert tone="info">
          The pull request must be in <strong>{repo}</strong>. NEXORA fetches its metadata from GitHub (state, merge status, author, review counts) as evidence for reviewers.
        </Alert>
        <Field label="Pull request URL" required error={localError}>
          {(p) => <Input {...p} value={prUrl} onChange={(e) => setPrUrl(e.target.value)} placeholder={`https://github.com/${repo}/pull/123`} autoFocus />}
        </Field>
        {multi ? (
          open_.length > 0 ? (
            <Field label="Milestone" required hint="The submission is reviewed and paid against this milestone only.">
              {(p) => (
                <Select {...p} value={String(milestoneIndex)} onChange={(e) => setMilestoneIndex(Number(e.target.value))}>
                  {open_.map((m) => (
                    <option key={m.index} value={m.index}>
                      Milestone {m.index + 1}: {m.title} · {m.amount} · {m.requiredApprovals} approval(s)
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : (
            <Alert tone="warning">No milestone is open for submissions.</Alert>
          )
        ) : null}
        <Field label="Title">{(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} placeholder="Defaults to the PR title from GitHub" />}</Field>
        <Field label="Notes for reviewers">{(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />}</Field>
        <MutationError error={submit.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={submit.isPending} disabled={multi && open_.length === 0}>
            Submit for review
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
