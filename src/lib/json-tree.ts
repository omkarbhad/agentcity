/** The rows of a JSON tree, found by position so a tree with millions of values stays cheap to show. */

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** Child positions from the root down; the root itself is `[]`. */
export type JsonPath = readonly number[]

/** Which children of an open value are open too, by position in ascending order. */
export type OpenNode = ReadonlyMap<number, OpenNode>

export interface JsonRow {
  path: JsonPath
  /** Null for the root. */
  key: string | number | null
  value: JsonValue
}

const keysOf = new WeakMap<object, string[]>()

function keys(value: Record<string, JsonValue>): string[] {
  let found = keysOf.get(value)
  if (!found) keysOf.set(value, (found = Object.keys(value)))
  return found
}

export function isContainer(value: JsonValue): value is JsonValue[] | Record<string, JsonValue> {
  return value !== null && typeof value === "object"
}

export function childCount(value: JsonValue): number {
  if (!isContainer(value)) return 0
  return Array.isArray(value) ? value.length : keys(value).length
}

export function childAt(value: JsonValue, index: number): { key: string | number; value: JsonValue } {
  if (Array.isArray(value)) return { key: index, value: value[index] }
  const key = keys(value as Record<string, JsonValue>)[index]
  return { key, value: (value as Record<string, JsonValue>)[key] }
}

const sizes = new WeakMap<OpenNode, { value: JsonValue; rows: number }>()

/** Rows below an open value: its children and everything open inside them. */
function rowsBelow(value: JsonValue, open: OpenNode): number {
  const known = sizes.get(open)
  if (known?.value === value) return known.rows
  let rows = childCount(value)
  for (const [index, child] of open) rows += rowsBelow(childAt(value, index).value, child)
  sizes.set(open, { value, rows })
  return rows
}

/** Rows in the tree, the root's own among them; `open` is null while the root is closed. */
export function countRows(root: JsonValue, open: OpenNode | null): number {
  return 1 + (open ? rowsBelow(root, open) : 0)
}

export function rowAt(root: JsonValue, open: OpenNode | null, row: number): JsonRow {
  if (row === 0 || !open) return { path: [], key: null, value: root }
  const path: number[] = []
  let parent = root
  let node: OpenNode = open
  let left = row - 1
  descend: for (;;) {
    let before = 0
    for (const [index, child] of node) {
      const start = index + before
      if (left <= start) break
      const value = childAt(parent, index).value
      const size = rowsBelow(value, child)
      if (left <= start + size) {
        path.push(index)
        parent = value
        node = child
        left -= start + 1
        continue descend
      }
      before += size
    }
    const index = left - before
    return { path: [...path, index], ...childAt(parent, index) }
  }
}

function openNode(open: OpenNode | null, path: JsonPath): OpenNode | null {
  let node = open
  for (const index of path) node = node?.get(index) ?? null
  return node
}

export function isOpen(open: OpenNode | null, path: JsonPath): boolean {
  return openNode(open, path) !== null
}

const CLOSED: OpenNode = new Map()

/** Opens or closes a value, opening the ones around it as needed. */
export function setOpen(open: OpenNode | null, path: JsonPath, opened: boolean): OpenNode | null {
  if (path.length === 0) return opened ? (open ?? CLOSED) : null
  const [index, ...rest] = path
  const child = setOpen(open?.get(index) ?? null, rest, opened)
  const next = new Map(open ?? CLOSED)
  next.delete(index)
  if (child) next.set(index, child)
  return new Map([...next].sort((a, b) => a[0] - b[0]))
}

/** Opens the root and the first `limit` lists and objects directly inside it. */
export function openOneLevel(root: JsonValue, limit = 200): OpenNode {
  const open = new Map<number, OpenNode>()
  for (let i = 0; i < Math.min(limit, childCount(root)); i++) {
    if (isContainer(childAt(root, i).value)) open.set(i, CLOSED)
  }
  return open
}

/** The value at a path, or undefined when the document no longer has one there. */
export function valueAt(root: JsonValue, path: JsonPath): JsonValue | undefined {
  let value = root
  for (const index of path) {
    if (index >= childCount(value)) return undefined
    value = childAt(value, index).value
  }
  return value
}

/** A path as JSONPath text, such as `$.items[3]["a b"]`. */
export function pathText(root: JsonValue, path: JsonPath): string {
  let text = "$"
  let value = root
  for (const index of path) {
    const child = childAt(value, index)
    if (typeof child.key === "number") text += `[${child.key}]`
    else text += /^[A-Za-z_$][\w$]*$/.test(child.key) ? `.${child.key}` : `[${JSON.stringify(child.key)}]`
    value = child.value
  }
  return text
}

/** Values whose key or content contains `query`, with the values around them, in document order. */
export function searchRows(root: JsonValue, query: string, limit = 10_000): { rows: JsonRow[]; truncated: boolean } {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
  const rows: JsonRow[] = [{ path: [], key: null, value: root }]
  let truncated = false
  const visit = (value: JsonValue, path: JsonPath): boolean => {
    let found = false
    for (let i = 0; i < childCount(value); i++) {
      if (rows.length > limit) {
        truncated = true
        break
      }
      const child = childAt(value, i)
      const at = rows.length
      const row = { path: [...path, i], ...child }
      rows.push(row)
      const nested = isContainer(child.value)
      const matches = pattern.test(String(child.key)) || (!nested && pattern.test(String(child.value)))
      const inside = nested && visit(child.value, row.path)
      if (matches || inside) found = true
      else rows.length = at
    }
    return found
  }
  visit(root, [])
  return { rows, truncated }
}
