"use client"

import { Suspense } from "react"
import { AppSidebar } from "@/components/dashboard/app-sidebar"
import { GitHubReposTab } from "@/components/dashboard/github-repos-tab"

export default function ReposPage() {
  return (
    <>
      <AppSidebar />
      <Suspense fallback={null}>
        <GitHubReposTab />
      </Suspense>
    </>
  )
}
