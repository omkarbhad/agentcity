"use client"

import { Suspense, useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { AppSidebar } from "@/components/dashboard/app-sidebar"
import { MyProjectsTab } from "@/components/dashboard/my-projects-tab"
import { NewCityDialog } from "@/components/dashboard/new-city-dialog"

export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardContent />
    </Suspense>
  )
}

function DashboardContent() {
  const searchParams = useSearchParams()
  const groupId = searchParams.get("group")
  const [showNewDialog, setShowNewDialog] = useState(false)
  const [initialCityInput, setInitialCityInput] = useState<string | undefined>()

  useEffect(() => {
    const input = searchParams.get("new")
    if (input) {
      setInitialCityInput(input)
      setShowNewDialog(true)
    }
  }, [searchParams])

  return (
    <>
      <AppSidebar activeGroupId={groupId} />
      <MyProjectsTab groupId={groupId} onCreateCity={() => setShowNewDialog(true)} />

      <NewCityDialog
        open={showNewDialog}
        onOpenChange={(open) => {
          setShowNewDialog(open)
          if (!open) setInitialCityInput(undefined)
        }}
        initialInput={initialCityInput}
      />
    </>
  )
}
