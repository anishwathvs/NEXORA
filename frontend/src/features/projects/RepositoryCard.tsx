import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationError } from "../../components/MutationError";
import { QueryView } from "../../components/QueryView";
import {
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  DescriptionList,
  LoadingRows,
} from "../../components/ui";
import { projectsApi } from "../../lib/api/projects";
import { queryKeys } from "../../lib/api/queryKeys";
import type { Project } from "../../lib/api/types";
import { formatDateTime } from "../../lib/format";
import { OwnershipBadge, RepositoryStatusBadges } from "./RepositoryEvidence";

/**
 * Repository evidence for maintainers: re-check the repository on GitHub and
 * prove control by committing a file. Control is never inferred from the
 * repository being public or from the server's own GitHub token.
 */
export function RepositoryCard({ project }: { project: Project }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: queryKeys.projects.repository(project.id),
    queryFn: () => projectsApi.repository(project.id),
  });
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.projects.detail(project.id) }),
      qc.invalidateQueries({
        queryKey: queryKeys.projects.repository(project.id),
      }),
    ]);
  const check = useMutation({
    mutationFn: () => projectsApi.checkRepository(project.id),
    onSuccess: refresh,
  });
  const verify = useMutation({
    mutationFn: () => projectsApi.verifyOwnership(project.id),
    onSuccess: refresh,
  });

  return (
    <Card>
      <CardHeader
        title="Repository verification"
        description="What GitHub confirms about this repository, and who controls it"
      />
      <QueryView
        query={q}
        loading={
          <LoadingRows rows={2} label="Loading repository verification" />
        }
      >
        {(v) => {
          const verified = v.ownership.status === "VERIFIED";
          return (
            <CardBody className="space-y-4">
              <DescriptionList
                columns={1}
                items={[
                  {
                    label: "Repository",
                    value: <RepositoryStatusBadges project={project} />,
                  },
                  {
                    label: "GitHub says",
                    value: v.repository.detail ? (
                      <span>
                        {v.repository.detail}
                        {v.repository.checkedAt ? (
                          <span className="text-ink-muted">
                            {" "}
                            · checked {formatDateTime(v.repository.checkedAt)}
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      "Not checked yet"
                    ),
                  },
                  ...(v.repository.githubRepoId
                    ? [
                        {
                          label: "GitHub repository id",
                          value: (
                            <code className="font-mono text-[12px]">
                              {v.repository.githubRepoId}
                            </code>
                          ),
                        },
                      ]
                    : []),
                  {
                    label: "Control",
                    value: <OwnershipBadge project={project} />,
                  },
                  ...(v.ownership.detail
                    ? [{ label: "Evidence", value: v.ownership.detail }]
                    : []),
                ]}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon="refresh"
                  loading={check.isPending}
                  onClick={() => check.mutate()}
                >
                  Re-check on GitHub
                </Button>
              </div>
              <MutationError
                error={check.error}
                title="Could not check the repository"
              />
              {!verified && v.instructions ? (
                <div className="space-y-2 rounded-lg border border-line p-3.5">
                  <h3 className="text-[13px] font-semibold text-ink">
                    Prove you control {project.githubFullName}
                  </h3>
                  <p className="text-[13px] text-ink-muted">
                    Commit a file named{" "}
                    <code className="font-mono">{v.instructions.file}</code> to
                    the repository root on{" "}
                    {v.instructions.branch ? (
                      <code className="font-mono">{v.instructions.branch}</code>
                    ) : (
                      "the default branch"
                    )}{" "}
                    containing this line, then verify. Only someone with write
                    access can do this. Installing the GitHub webhook below also
                    counts as proof.
                  </p>
                  <pre className="rounded bg-surface-sunken px-3 py-2 font-mono text-[12px] break-all whitespace-pre-wrap">
                    {v.instructions.line}
                  </pre>
                  <Button
                    size="sm"
                    icon="check"
                    loading={verify.isPending}
                    onClick={() => verify.mutate()}
                  >
                    Verify from file
                  </Button>
                  <MutationError
                    error={verify.error}
                    title="Control not verified"
                  />
                </div>
              ) : null}
              {verified ? (
                <Alert tone="success" title="Control verified">
                  Verified{" "}
                  {v.ownership.verifiedAt
                    ? formatDateTime(v.ownership.verifiedAt)
                    : ""}
                  . This proves write or admin access to the repository, not
                  legal ownership.
                </Alert>
              ) : null}
            </CardBody>
          );
        }}
      </QueryView>
    </Card>
  );
}
