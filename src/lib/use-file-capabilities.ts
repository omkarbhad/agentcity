import { useQuery } from "@tanstack/react-query"
import { fileCapabilities } from "@/lib/tauri"

/** Whether files in this project can be edited, and why not. */
export function useFileCapabilities(repoUrl: string | null | undefined) {
  const { data } = useQuery({
    queryKey: ["file-capabilities", repoUrl],
    enabled: !!repoUrl,
    queryFn: () => fileCapabilities(repoUrl!),
    staleTime: Infinity,
  })
  return data ?? { editable: false, reason: null }
}

/**
 * Whether the project is a folder on this computer rather than a GitHub download. Only the
 * backend can tell: `owner/repo` is a GitHub address that looks like a path.
 */
export const useIsLocalProject = (repoUrl: string | null | undefined) => useFileCapabilities(repoUrl).editable
