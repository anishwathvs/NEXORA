import { Badge, type Tone } from "../../components/ui";
import type {
  OwnershipMethod,
  Project,
  RepositoryCheckStatus,
} from "../../lib/api/types";

const REPOSITORY: Record<RepositoryCheckStatus, { label: string; tone: Tone }> =
  {
    FOUND: { label: "Exists on GitHub", tone: "success" },
    NOT_FOUND: { label: "Not found on GitHub", tone: "warning" },
    UNAVAILABLE: { label: "GitHub could not be checked", tone: "warning" },
    NOT_CHECKED: { label: "Not checked", tone: "outline" },
  };

const OWNERSHIP_METHOD: Record<OwnershipMethod, string> = {
  REPOSITORY_FILE: "committed .nexora-verify file",
  SIGNED_WEBHOOK: "signed webhook delivery",
};

/** "Exists", "accessible" and "controlled" as three separate facts. */
export function RepositoryStatusBadges({ project }: { project: Project }) {
  const status = project.repositoryStatus ?? "NOT_CHECKED";
  const r = REPOSITORY[status];
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge tone={r.tone} dot>
        {r.label}
      </Badge>
      {status === "FOUND" ? (
        <Badge tone="outline">
          {project.repositoryPrivate ? "Private" : "Public"}
        </Badge>
      ) : null}
      {status === "FOUND" && project.repositoryArchived ? (
        <Badge tone="warning">Archived</Badge>
      ) : null}
    </span>
  );
}

export function OwnershipBadge({ project }: { project: Project }) {
  return project.ownershipStatus === "VERIFIED" && project.ownershipMethod ? (
    <Badge tone="success" dot>
      Control verified · {OWNERSHIP_METHOD[project.ownershipMethod]}
    </Badge>
  ) : (
    <Badge tone="outline">Control not verified</Badge>
  );
}
