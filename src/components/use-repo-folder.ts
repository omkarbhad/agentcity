import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { open as openFileDialog } from "@tauri-apps/plugin-dialog"
import { isTauri, repoFolder, setRepoFolder } from "@/lib/tauri"

/** Where new copies of GitHub repositories go, and how to change it. */
export function useRepoFolder() {
  const queryClient = useQueryClient()
  const { data: folder } = useQuery({ queryKey: ["repo-folder"], queryFn: repoFolder, enabled: isTauri() })
  const [problem, setProblem] = useState<string | null>(null)
  const save = async (path: string | null) => {
    setProblem(null)
    try {
      queryClient.setQueryData(["repo-folder"], await setRepoFolder(path))
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }
  const choose = async () => {
    const path = await openFileDialog({ directory: true, title: "Save GitHub repositories in", defaultPath: folder?.path })
    if (path) await save(path)
  }
  return { folder, problem, choose, reset: () => save(null) }
}
