import { randomUUID } from 'node:crypto'
import { test, expect, mbox, TOKEN } from './fixtures'
import { openPreferences, row } from './helpers-actions'
import { settled } from './settled'
import contract from '../../docs/contracts/inbox-rules.json' with { type: 'json' }

test('four inbox rules skip baseline and disabled mail, match exact header combinations once and preserve unread flags', async ({ page: app, account, mailbox, request, baseURL }) => {
  const { rules, before, disabled, arrivals } = contract
  const destination = rules.find(rule => rule.action.type === 'move')!.action.value!
  const keyword = rules.find(rule => rule.action.type === 'label')!.action.value!
  const reset = await request.put(`${baseURL}/api/rules`, { headers: { 'x-leoposta-token': TOKEN }, data: { rules: [] } })
  expect(reset.status()).toBe(200)
  await mailbox.createFolder(destination)
  const status = await mailbox.with(client => client.status(mbox(destination), { uidNext: true }))
  if (!status || !status.uidNext) throw new Error('Dovecot did not return the next destination UID')
  const append = async (messages: typeof arrivals) => mailbox.with(async client => {
    const rows = []
    for (const message of messages) {
      const headers = [
        `From: "${message.from}" <${message.fromAddress}>`,
        'To: ' + message.to.join(', '),
        ...(message.cc.length ? ['Cc: ' + message.cc.join(', ')] : []),
        'Subject: ' + message.subject,
        `Message-ID: <${randomUUID()}@example.test>`,
        'Date: ' + new Date().toUTCString(),
      ]
      const result = await client.append('INBOX', [...headers, '', 'Body'].join('\r\n'))
      if (!result || !result.uid) throw new Error('Dovecot did not return an append UID')
      rows.push({ uid: result.uid, subject: message.subject, flags: [] as string[] })
    }
    return rows
  })
  const snapshot = async (folder: string) => (await mailbox.messages(folder)).map(({ uid, subject, flags }) => ({
    uid, subject, flags: flags.filter(flag => flag !== '\\Recent').sort(),
  }))
  const refresh = async (subject: string) => {
    await app.reload()
    await expect(row(app, subject)).toBeVisible()
    await settled(app)
  }
  const save = async () => {
    await app.getByRole('button', { name: 'Save rules' }).click()
    await expect(app.getByText('Saved 4 rules', { exact: true })).toBeVisible()
    await app.getByRole('button', { name: 'Close preferences' }).click()
    await settled(app)
  }

  const baseline = await append([before])
  await app.goto('/')
  await expect(app.locator('.sidebar')).toBeVisible()
  await expect(row(app, before.subject)).toBeVisible()
  await openPreferences(app, 'Rules')
  for (const rule of rules) {
    await app.getByRole('button', { name: '+ Add rule' }).click()
    const card = app.locator('.rule-card').last()
    await card.getByLabel('Enabled').uncheck()
    for (const [index, condition] of rule.conditions.entries()) {
      if (index > 0) await card.getByRole('button', { name: '+ Add condition' }).click()
      const line = card.locator('.rule-cond').nth(index)
      await line.getByLabel('Condition field').selectOption(condition.field)
      await line.getByLabel('Condition operator').selectOption(condition.operator)
      await line.getByLabel('Condition value').fill(condition.value)
    }
    await card.getByLabel('Rule action').selectOption(rule.action.type)
    if (rule.action.type === 'move') await card.getByLabel('Move to folder').selectOption(mbox(destination))
    if (rule.action.type === 'label') await card.getByLabel('Label', { exact: true }).fill(keyword)
  }
  await save()
  expect(await snapshot('INBOX')).toEqual(baseline)
  expect(await snapshot(destination)).toEqual([])
  await app.goto('about:blank')
  const paused = await append([disabled])
  await app.goto('/')
  await expect(row(app, disabled.subject)).toBeVisible()
  await settled(app)
  expect(await snapshot('INBOX')).toEqual([...baseline, ...paused])
  expect(await snapshot(destination)).toEqual([])

  await openPreferences(app, 'Rules')
  await expect(app.locator('.rule-card')).toHaveCount(4)
  for (const [index, rule] of rules.entries()) {
    const enabled = app.locator('.rule-card').nth(index).getByLabel('Enabled')
    await expect(enabled).not.toBeChecked()
    if (rule.enabled) await enabled.check()
  }
  await save()
  await refresh(disabled.subject)
  expect(await snapshot('INBOX')).toEqual([...baseline, ...paused])
  expect(await snapshot(destination)).toEqual([])

  await app.goto('about:blank')
  const fresh = await append(arrivals)
  const original = [...baseline, ...paused, ...fresh]
  expect(await snapshot('INBOX')).toEqual(original)
  await app.goto('/')
  await expect(row(app, arrivals.at(-1)!.subject)).toBeVisible()
  await settled(app)
  const moved = fresh.find((_, index) => arrivals[index].expected === 'move')!
  const labeled = fresh.find((_, index) => arrivals[index].expected === 'label')!
  const starred = fresh.find((_, index) => arrivals[index].expected === 'star')!
  const inbox = original.filter(message => message.uid !== moved.uid)
  const filed = [{ ...moved, uid: status.uidNext }]
  await expect(row(app, moved.subject)).toHaveCount(0)
  expect(await snapshot(destination)).toEqual(filed)
  expect(await snapshot('INBOX')).toEqual(inbox.map(message => {
    if (message === labeled) return { ...message, flags: [keyword] }
    if (message === starred) return { ...message, flags: ['\\Flagged'] }
    return message
  }))

  await app.goto('about:blank')
  await mailbox.with(async client => {
    await client.mailboxOpen('INBOX')
    await client.messageFlagsRemove(starred.uid, ['\\Flagged'], { uid: true })
    await client.messageFlagsRemove(labeled.uid, [keyword], { uid: true })
  })
  expect(await snapshot('INBOX')).toEqual(inbox)
  await app.goto('/')
  await expect(row(app, starred.subject)).toBeVisible()
  await settled(app)
  expect(await snapshot('INBOX')).toEqual(inbox)
  expect(await snapshot(destination)).toEqual(filed)
})
