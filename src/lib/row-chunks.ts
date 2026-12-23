import { useMemo, useReducer } from "react"

export const CHUNK_ROWS = 200
/** Chunks kept in memory; the ones furthest from the screen go first. */
const MAX_CHUNKS = 60
const MAX_LOADING = 2

export type LoadRows<T> = (offset: number, limit: number) => Promise<T[]>

/** Rows fetched in chunks as they come on screen. */
export class RowChunks<T> {
  error: string | null = null
  private chunks = new Map<number, T[]>()
  private loading = new Set<number>()
  private failed = new Set<number>()
  private first = 0
  private last = 0

  constructor(
    private readonly load: LoadRows<T>,
    private readonly changed: () => void,
  ) {}

  /** The row, or undefined until it has loaded. */
  at(row: number): T | undefined {
    return this.chunks.get(Math.floor(row / CHUNK_ROWS))?.[row % CHUNK_ROWS]
  }

  /** Rows loaded from the start without a gap, for showing a list before its length is known. */
  get loadedFromStart(): number {
    let rows = 0
    for (let i = 0; this.chunks.has(i); i++) {
      const size = this.chunks.get(i)!.length
      rows += size
      if (size < CHUNK_ROWS) break
    }
    return rows
  }

  /** Whether the end of the list has been read, starting from the top. */
  get reachedEnd(): boolean {
    return this.loadedFromStart % CHUNK_ROWS !== 0
  }

  /** Says which rows are on screen; loads what is missing, a couple of chunks at a time. */
  want(first: number, end: number): void {
    this.first = Math.floor(first / CHUNK_ROWS)
    this.last = Math.floor(Math.max(first, end - 1) / CHUNK_ROWS)
    this.loadNext()
  }

  // A fast scroll passes many chunks. Only the ones still on screen when a slot frees up load.
  private loadNext(): void {
    for (let i = this.first; i <= this.last && this.loading.size < MAX_LOADING; i++) {
      if (this.chunks.has(i) || this.loading.has(i) || this.failed.has(i)) continue
      this.loading.add(i)
      this.load(i * CHUNK_ROWS, CHUNK_ROWS)
        .then((rows) => {
          this.chunks.set(i, rows)
          this.dropFarthest()
        })
        .catch((error: unknown) => {
          this.failed.add(i)
          this.error = error instanceof Error ? error.message : String(error)
        })
        .finally(() => {
          this.loading.delete(i)
          this.changed()
          this.loadNext()
        })
    }
  }

  private dropFarthest(): void {
    if (this.chunks.size <= MAX_CHUNKS) return
    const middle = (this.first + this.last) / 2
    const farthest = [...this.chunks.keys()].reduce((a, b) => (Math.abs(b - middle) > Math.abs(a - middle) ? b : a))
    this.chunks.delete(farthest)
  }
}

/** Chunked rows that start afresh whenever `key` changes. */
export function useRowChunks<T>(load: LoadRows<T>, key: string): RowChunks<T> {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  // `key` stands for everything `load` depends on.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => new RowChunks(load, redraw), [key])
}
