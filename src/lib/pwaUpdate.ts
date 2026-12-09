import { writable } from 'svelte/store'
import { registerSW } from 'virtual:pwa-register'

export const pwaUpdate = writable<(() => Promise<void>) | null>(null)

let registration: ServiceWorkerRegistration | undefined

export function watchPwaUpdates(register: typeof registerSW = registerSW): void {
  const update = register({
    onNeedRefresh: () => pwaUpdate.set(() => update(true)),
    onRegisteredSW: (_url, reg) => { registration = reg },
  })
}

export function checkPwaUpdate(): void {
  void registration?.update().catch(() => {})
}
