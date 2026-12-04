import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Project } from "../../lib/api/types";
import { OwnershipBadge, RepositoryStatusBadges } from "./RepositoryEvidence";

const project = (over: Partial<Project>): Project =>
  ({ id: "p", githubFullName: "acme/core", ...over }) as Project;

describe('repository evidence keeps "exists", "accessible" and "controlled" apart', () => {
  it("a public repository GitHub found is not called controlled", () => {
    const p = project({
      repositoryStatus: "FOUND",
      repositoryPrivate: false,
      ownershipStatus: "UNVERIFIED",
    });
    render(
      <>
        <RepositoryStatusBadges project={p} />
        <OwnershipBadge project={p} />
      </>,
    );
    expect(screen.getByText("Exists on GitHub")).toBeInTheDocument();
    expect(screen.getByText("Public")).toBeInTheDocument();
    expect(screen.getByText("Control not verified")).toBeInTheDocument();
  });

  it("names the evidence behind verified control", () => {
    render(
      <OwnershipBadge
        project={project({
          ownershipStatus: "VERIFIED",
          ownershipMethod: "SIGNED_WEBHOOK",
        })}
      />,
    );
    expect(
      screen.getByText("Control verified · signed webhook delivery"),
    ).toBeInTheDocument();
  });

  it("never reports a repository GitHub could not check as missing", () => {
    render(
      <>
        <RepositoryStatusBadges
          project={project({ repositoryStatus: "UNAVAILABLE" })}
        />
        <RepositoryStatusBadges
          project={project({ repositoryStatus: "NOT_FOUND" })}
        />
        <RepositoryStatusBadges project={project({})} />
      </>,
    );
    expect(screen.getByText("GitHub could not be checked")).toBeInTheDocument();
    expect(screen.getByText("Not found on GitHub")).toBeInTheDocument();
    expect(screen.getByText("Not checked")).toBeInTheDocument();
    expect(screen.queryByText("Public")).not.toBeInTheDocument();
  });
});
