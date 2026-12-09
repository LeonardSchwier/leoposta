import { Router } from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installedVersions } from '../lib/installed.js'

const router = Router()
const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

router.get('/version', (req, res) => {
  res.json(installedVersions(SERVER_DIR))
})

export default router
