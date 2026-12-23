const holders: (() => boolean)[] = []

/** For a page that keeps edits in memory: `unsaved` tells whether it holds any right now. */
export function holdsUnsavedFiles(unsaved: () => boolean) {
  holders.push(unsaved)
}

/** Whether closing the app now would lose an edit. */
export const hasUnsavedFiles = () => holders.some((unsaved) => unsaved())
