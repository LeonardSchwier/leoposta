import express from 'express'

const MAX_IMPORT_MB = 35
const parse = express.json({ limit: `${MAX_IMPORT_MB}mb` })

export function importBody(req, res, next) {
  parse(req, res, (err) => {
    if (err?.type !== 'entity.too.large') return next(err)
    res.status(413).json({ error: `The file is too large to import (the limit is ${MAX_IMPORT_MB} MB).`, code: 'too_large' })
  })
}
