// One answer to "is this path that directory, or under it" — it was written in a dozen places,
// two of them by `relative()` and a test for a leading "..", which calls a child named `..cache`
// outside. Both paths are taken as given: absolute, and already as real as the caller needs
// (permission/evaluate.ts realPath follows links).

/** `path` is `dir` or lies under it. A name that only begins like `dir` is not under it
 *  (`/srv/application` and `/srv/app`); the root directory holds everything. */
export function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith("/") ? dir : dir + "/")
}

/** `path` relative to `dir` when it is `dir` ("") or lies under it; undefined otherwise. The one
 *  answer for "show it relative to the project": by `within`, so `..cache` under the project is
 *  `..cache`, not outside. */
export function relativeWithin(path: string, dir: string): string | undefined {
  if (!within(path, dir)) return undefined
  return path === dir ? "" : path.slice(dir.endsWith("/") ? dir.length : dir.length + 1)
}
