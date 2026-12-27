const editing = new Map<number, () => void>()
const nameOf = (id: number) => `leoposta-outbox-${id}`
const browserLocks = (): LockManager | undefined => globalThis.navigator?.locks

export const canSeeOtherWindows = (): boolean => !!browserLocks()

export async function claimForEdit(id: number): Promise<boolean> {
  if (editing.has(id)) return false
  const locks = browserLocks()
  if (!locks) {
    editing.set(id, () => {})
    return true
  }
  return new Promise<boolean>((resolve, reject) => {
    locks.request(nameOf(id), { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(false)
        return undefined
      }
      return new Promise<void>((free) => {
        editing.set(id, free)
        resolve(true)
      })
    }).catch(reject)
  })
}

export function endEdit(id: number): void {
  editing.get(id)?.()
  editing.delete(id)
}

export async function ifNotInUse(id: number, run: () => Promise<void>): Promise<void> {
  if (editing.has(id)) return
  const locks = browserLocks()
  if (!locks) {
    editing.set(id, () => {})
    try {
      return await run()
    } finally {
      editing.delete(id)
    }
  }
  await locks.request(nameOf(id), { ifAvailable: true }, (lock) => (lock ? run() : undefined))
}
