const STEP_SIZE = 800
/** Every step redraws the city and its shadows, so a huge one takes larger steps instead of more of them. */
const MAX_STEPS = 30

function topFolder(path: string): string {
  const slash = path.indexOf("/")
  return slash === -1 ? "" : path.slice(0, slash)
}

/** The files a large city shows in each step, folder after folder, as indices into `files`. */
export function loadingSteps(files: { path: string }[]): number[][] {
  const folders = files.map((file) => topFolder(file.path))
  const order = files.map((_, index) => index).sort((a, b) => folders[a].localeCompare(folders[b]) || a - b)
  const size = Math.max(STEP_SIZE, Math.ceil(files.length / MAX_STEPS))
  const steps: number[][] = []
  for (let start = 0; start < order.length; start += size) steps.push(order.slice(start, start + size))
  return steps
}
