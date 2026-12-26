import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'
import { openStore } from './store.js'

const ROLE = 'leoposta-offline-check'

export function checkStore(dir) {
  const store = openStore(dir)
  try {
    store.repair()
  } finally {
    store.close()
  }
}

export function checkStoreInWorker(dir) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { role: ROLE, dir } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) => reject(new Error(`the check of the offline copy stopped with code ${code}`)))
  })
}

if (!isMainThread && workerData?.role === ROLE) {
  checkStore(workerData.dir)
  parentPort.postMessage(true)
}
