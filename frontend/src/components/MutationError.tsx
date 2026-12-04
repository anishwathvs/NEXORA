import { ApiError, errorMessage } from '../lib/api/client'
import { Alert } from './ui'

/** Server-side validation and authorisation errors from a mutation, verbatim. */
export function MutationError({ error, title }: { error: unknown; title?: string }) {
  if (!error) return null
  const messages = error instanceof ApiError ? error.messages : [errorMessage(error)]
  const heading =
    title ??
    (error instanceof ApiError
      ? error.isForbidden
        ? 'Not permitted'
        : error.isConflict
          ? 'Conflict'
          : error.status === 400
            ? 'Please correct the following'
            : 'Request failed'
      : 'Request failed')
  return (
    <Alert tone="danger" title={heading}>
      {messages.length === 1 ? messages[0] : (
        <ul>
          {messages.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
    </Alert>
  )
}
