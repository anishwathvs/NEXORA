import type { CommitmentStatus, EventType, Severity } from '../../lib/api/types'

/**
 * WHEN presets offered by the studio, mapped onto the backend's trigger
 * model (event type + optional minimum severity + optional major bump).
 */
export interface TriggerPreset {
  id: string
  label: string
  description: string
  eventType: EventType
  /** Severity floor the preset implies; the user may raise it. */
  minSeverity: Severity | null
  /** Whether the "major version bump" condition applies to this trigger. */
  versioned: boolean
}

export const TRIGGER_PRESETS: TriggerPreset[] = [
  {
    id: 'critical-release',
    label: 'Critical release',
    description: 'The upstream project publishes a release flagged as critical.',
    eventType: 'RELEASE',
    minSeverity: 'CRITICAL',
    versioned: true,
  },
  {
    id: 'breaking-change',
    label: 'Breaking change',
    description: 'The upstream project ships a change that breaks its API.',
    eventType: 'BREAKING_CHANGE',
    minSeverity: null,
    versioned: true,
  },
  {
    id: 'security',
    label: 'Security vulnerability',
    description: 'A security advisory is published for the upstream project.',
    eventType: 'SECURITY_ADVISORY',
    minSeverity: 'HIGH',
    versioned: false,
  },
  {
    id: 'abandonment',
    label: 'Maintainer abandonment',
    description: 'The upstream project is no longer maintained.',
    eventType: 'MAINTAINER_ABANDONMENT',
    minSeverity: null,
    versioned: false,
  },
  {
    id: 'deprecation',
    label: 'Deprecation',
    description: 'The upstream project deprecates the API or package you use.',
    eventType: 'DEPRECATION',
    minSeverity: null,
    versioned: false,
  },
  {
    id: 'chain',
    label: 'Upstream migration completed',
    description: 'Chain reaction: the upstream project finished its own funded migration.',
    eventType: 'MIGRATION_COMPLETED',
    minSeverity: null,
    versioned: false,
  },
]

export const PRIMARY_PRESET_IDS = ['critical-release', 'breaking-change', 'security', 'abandonment']

export function presetFor(eventType: EventType, minSeverity: Severity | null): TriggerPreset {
  if (eventType === 'RELEASE' && minSeverity !== 'CRITICAL') {
    return { ...TRIGGER_PRESETS[0], id: 'release', label: 'Release', minSeverity: null, description: 'The upstream project publishes a release.' }
  }
  return TRIGGER_PRESETS.find((p) => p.eventType === eventType) ?? TRIGGER_PRESETS[0]
}

export const SEVERITIES: Severity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']

/** Lifecycle shown as a stepper; terminal side states are rendered separately. */
export const LIFECYCLE: { status: CommitmentStatus; label: string }[] = [
  { status: 'DRAFT', label: 'Draft' },
  { status: 'ACTIVE', label: 'Active' },
  { status: 'TRIGGERED', label: 'Triggered' },
  { status: 'MIGRATION_SUBMITTED', label: 'Migration submitted' },
  { status: 'APPROVED', label: 'Approved' },
  { status: 'EXECUTING', label: 'Executing' },
  { status: 'EXECUTED', label: 'Completed' },
]

export const STATUS_GROUPS: { value: string; label: string; statuses: CommitmentStatus[] }[] = [
  { value: 'DRAFT', label: 'Draft', statuses: ['DRAFT'] },
  { value: 'ACTIVE', label: 'Active', statuses: ['ACTIVE'] },
  { value: 'TRIGGERED', label: 'Triggered', statuses: ['TRIGGERED'] },
  { value: 'MIGRATION_SUBMITTED', label: 'Migration submitted', statuses: ['MIGRATION_SUBMITTED'] },
  { value: 'APPROVED', label: 'Approved', statuses: ['APPROVED'] },
  { value: 'EXECUTING', label: 'Executing', statuses: ['EXECUTING'] },
  { value: 'EXECUTED', label: 'Completed', statuses: ['EXECUTED'] },
  { value: 'EXPIRED', label: 'Expired', statuses: ['EXPIRED'] },
  { value: 'CANCELLED', label: 'Cancelled', statuses: ['CANCELLED'] },
]
