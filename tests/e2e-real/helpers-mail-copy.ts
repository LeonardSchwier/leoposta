import { readFileSync } from 'node:fs'
import { Mailbox, mbox } from './fixtures'
import { copyMail } from '../../server/fixtures/mailCopy.js'

type Sample = { folder: string, internal: string, subject: string }
type Window = { months: number, archive: boolean, total: number }
const contract: { asOf: string, samples: Sample[], windows: Window[] } =
  JSON.parse(readFileSync('docs/contracts/mail-copy.json', 'utf8'))
export const copyWindows = contract.windows

export async function seedCopyMail(mailbox: Mailbox, now = new Date()) {
  const { samples, totals }: { samples: (Sample & { date: Date })[], totals: Record<string, number[]> } = copyMail(contract, now)
  const day = now.toISOString().slice(0, 10)
  if (copyWindows.some((window, i) => totals[day][i] !== window.total)) throw Error('Seeded copy counts differ from the shared contract')
  await mailbox.createFolder('Archive')
  await mailbox.with(async client => {
    for (const sample of samples) {
      const content = await Mailbox.raw({
        subject: sample.subject, text: 'Stored text for ' + sample.subject,
        date: new Date('2020-01-03T10:00:00Z'),
      }, mailbox.email)
      await client.append(mbox(sample.folder), content, [], sample.date)
    }
  })
  return totals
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
