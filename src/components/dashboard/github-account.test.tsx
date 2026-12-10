import { describe, expect, it } from "vitest"
import type { Project } from "@/lib/projects"
import type { GitHubRepoSummary } from "@/lib/tauri"
import { accountFacts } from "./github-account"

const repo = (isPrivate: boolean) => ({ private: isPrivate }) as GitHubRepoSummary
const project = (status: string, repoUrl: string | null) => ({ status, repoUrl }) as Project

describe("accountFacts", () => {
  it("counts private repositories and only finished GitHub cities", () => {
    const projects = [
      project("COMPLETED", "https://github.com/acme/app"),
      project("PROCESSING", "https://github.com/acme/api"),
      project("COMPLETED", null),
    ]
    expect(accountFacts([repo(true), repo(false)], projects, 1200)).toEqual([
      "2 repositories (1 private)",
      "1 city built",
      "1,200 followers",
    ])
  })

  it("leaves followers out until the profile has loaded", () => {
    expect(accountFacts([repo(false)], [])).toEqual(["1 repository", "0 cities built"])
  })
})
