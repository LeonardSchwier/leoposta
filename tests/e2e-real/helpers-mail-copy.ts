import { readFileSync } from 'node:fs'
import { Mailbox, mbox } from './fixtures'

type Sample = { folder: string, internal: string, subject: string }
type Window = { months: number, archive: boolean, total: number }
const contract: { asOf: string, samples: Sample[], windows: Window[] } =
  JSON.parse(readFileSync('docs/contracts/mail-copy.json', 'utf8'))
export const copyWindows = contract.windows

function since(day: Date, months: number) {
  const end = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - months + 1, 0, 12))
  end.setUTCDate(Math.min(end.getUTCDate(), day.getUTCDate()))
  return end
}

function deliveryDate(sample: Sample, today: Date) {
  const anchor = new Date(contract.asOf)
  for (const months of [0, 3, 12]) {
    const base = since(anchor, months)
    for (const days of [0, 1]) {
      const expected = new Date(base.getTime() - days * 86_400_000)
      if (sample.internal === expected.toISOString().slice(0, 10)) {
        return new Date(since(today, months).getTime() - days * 86_400_000)
      }
    }
  }
  throw Error('Missing relative date for a shared mail example')
}

export async function seedCopyMail(mailbox: Mailbox) {
  const now = new Date()
  await mailbox.createFolder('Archive')
  await mailbox.with(async client => {
    for (const sample of contract.samples) {
      const content = await Mailbox.raw({
        subject: sample.subject, text: 'Stored text for ' + sample.subject,
        date: new Date('2020-01-03T10:00:00Z'),
      }, mailbox.email)
      await client.append(mbox(sample.folder), content, [], deliveryDate(sample, now))
    }
  })
}

export async function sourceCopyMail(mailbox: Mailbox) {
  const rows = []
  for (const folder of ['INBOX', 'Archive']) {
    for (const message of await mailbox.messages(folder)) {
      rows.push({ folder, uid: message.uid, subject: message.subject, flags: message.flags.slice().sort(), source: message.source })
    }
  }
  return rows
}
