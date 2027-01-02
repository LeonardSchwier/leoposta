<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { TasksAPI, type ApiTask, type TaskListEntry } from '../api'
  import { getState } from '../store'
  import { remindersChanged, forgetReminders } from '../lib/reminders'
  import { reminderChoices, reminderFor } from '../lib/reminderChoices'
  import { askNotificationPermission } from '../lib/newMailNotify'
  import { newTodoIcs, patchTodo, advanceTodo, nextDue, reminderOfTask, type TodoChange } from '../lib/todo'
  import { taskTree, dueFields, dueValue, dueLabel, overdue, repeatFields, repeatRule, type RepeatChoice, type TaskNode } from '../lib/taskList'
  import type { Reminder } from '../lib/icsPatch'
  import { QUEUED_NOTE } from '../lib/messageActions'
  import Dialog from './Dialog.svelte'
  import Icon from './Icon.svelte'

  let { showToast }: { showToast: (message: string, ms?: number) => void } = $props()

  const account = getState().accounts.find((a) => a.id === getState().activeAccountId)?.email

  let lists = $state<TaskListEntry[]>([])
  let configured = $state(true)
  let current = $state('')
  let tasks = $state<ApiTask[]>([])
  let skipped = $state(0)
  let offlineCopy = $state(false)
  let loading = $state(true)
  let busy = $state(false)
  let err = $state('')
  let showDone = $state(false)
  let quick = $state('')
  let listName = $state('')
  let step = $state('')
  let editingUid = $state<string | null>(null)
  let opened: ApiTask | null = null
  let form = $state({ summary: '', notes: '', date: '', time: '', freq: '' as RepeatChoice, interval: 1, reminder: '' as Reminder })
  let initial = $state({ summary: '', notes: '', date: '', time: '', freq: '' as RepeatChoice, interval: 1, reminder: '' as Reminder })
  let loadSeq = 0
  let alive = true

  const tree = $derived(taskTree(tasks))
  const editing = $derived(tasks.find((t) => t.uid === editingUid) ?? null)
  const editingSteps = $derived(editing ? tasks.filter((t) => t.parent === editing.uid && t.uid !== editing.uid) : [])

  const say = (message: string, ms?: number) => { if (alive) showToast(message, ms) }
  const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

  async function loadTasks() {
    const list = current
    const seq = ++loadSeq
    if (!list) { loading = false; return }
    try {
      const data = await TasksAPI.tasks(list, account)
      if (seq !== loadSeq) return
      tasks = data.tasks ?? []
      skipped = data.skipped ?? 0
      offlineCopy = data.offline === true
      err = ''
    } catch (e) {
      if (seq === loadSeq) err = messageOf(e)
    } finally {
      if (seq === loadSeq) loading = false
    }
  }

  async function loadLists() {
    try {
      const data = await TasksAPI.lists(account)
      if (!alive) return
      configured = data.configured !== false
      lists = data.lists ?? []
      offlineCopy = data.offline === true
      if (!lists.some((l) => l.href === current)) {
        current = lists[0]?.href ?? ''
        tasks = []
      }
      err = ''
      await loadTasks()
    } catch (e) {
      if (alive) { err = messageOf(e); loading = false }
    }
  }

  function selectList(href: string) {
    if (href === current) return
    current = href
    tasks = []
    skipped = 0
    loading = true
    editingUid = null
    void loadTasks()
  }

  async function change(run: (list: string) => Promise<void>): Promise<boolean> {
    if (busy) return false
    busy = true
    const list = current
    let ok = true
    try {
      await run(list)
    } catch (e) {
      ok = false
      say(messageOf(e), 6000)
    }
    await loadTasks()
    remindersChanged.update((n) => n + 1)
    busy = false
    return ok
  }

  function retire(list: string, task: ApiTask) {
    if (current !== list) return
    tasks = tasks.filter(t => t.href !== task.href)
    if (opened?.href === task.href) {
      editingUid = null
      opened = null
    }
  }

  function closeEditor() {
    if (busy) return
    editingUid = null
    opened = null
  }

  async function save(list: string, task: ApiTask, ics: string | null) {
    if (ics === null) throw new Error('This task cannot be changed here')
    const r = await TasksAPI.save({ list, ics, uid: task.uid, href: task.href, etag: task.etag }, account)
    retire(list, task)
    if (r.queued) say(QUEUED_NOTE)
  }

  async function create(list: string, summary: string, parent?: string) {
    const uid = crypto.randomUUID()
    const r = await TasksAPI.save({ list, ics: newTodoIcs({ uid, summary, parent }), uid, create: true }, account)
    if (r.queued) say(QUEUED_NOTE)
  }

  async function quickAdd(e: SubmitEvent) {
    e.preventDefault()
    const summary = quick.trim()
    if (summary && await change((list) => create(list, summary))) quick = ''
  }

  async function addStep() {
    const summary = step.trim()
    const parent = editing
    if (summary && parent && await change((list) => create(list, summary, parent.uid))) step = ''
  }

  async function toggle(task: ApiTask) {
    await change(async (list) => {
      if (task.done || !task.rrule) {
        await save(list, task, patchTodo(task.ics, { done: !task.done }))
        if (!task.done) forgetReminders(task.uid)
        return
      }
      if (task.next === undefined) throw new Error('This repeat cannot be calculated here. Change the repeat first.')
      if (task.next === null) {
        await save(list, task, patchTodo(task.ics, { done: true }))
        forgetReminders(task.uid)
        return
      }
      await save(list, task, advanceTodo(task.ics, task, task.next, task.nextCount))
      forgetReminders(task.uid)
      for (const s of tasks.filter((t) => t.parent === task.uid && t.done)) await save(list, s, patchTodo(s.ics, { done: false }))
      say(`Done. Next due ${dueLabel(nextDue(task, task.next) || task.next)}`, 6000)
    })
  }

  function open(task: ApiTask) {
    const due = dueFields(task.due)
    const repeat = repeatFields(task.rrule)
    initial = { summary: task.summary, notes: task.notes, date: due.date, time: due.time, freq: repeat.freq, interval: repeat.interval, reminder: reminderOfTask(task) }
    form = { ...initial }
    step = ''
    opened = task
    editingUid = task.uid
  }

  function changes(): TodoChange {
    const out: TodoChange = {}
    if (form.summary !== initial.summary) out.summary = form.summary.trim()
    if (form.notes !== initial.notes) out.notes = form.notes
    const moved = form.date !== initial.date || form.time !== initial.time
    if (moved) out.due = dueValue(form.date, form.time)
    if (form.date && (form.freq !== initial.freq || form.interval !== initial.interval)) out.rrule = repeatRule(form.freq, form.interval)
    const allDay = !form.time
    const reminder = moved && !form.date ? '' : moved && (initial.time === '') !== allDay ? reminderFor(allDay, form.reminder) : form.reminder
    if (reminder !== initial.reminder && reminder !== 'keep') out.reminder = reminder
    return out
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault()
    const task = opened
    if (busy || !editing || !task) return
    if (!form.summary.trim()) { say('Enter a title'); return }
    if (form.freq && form.freq !== 'custom' && (!Number.isInteger(form.interval) || form.interval < 1 || form.interval > 999)) { say('Repeat every: enter a number from 1 to 999'); return }
    const changed = changes()
    if (changed.reminder !== undefined && changed.reminder !== '') void askNotificationPermission()
    if (!Object.keys(changed).length) { closeEditor(); return }
    if (await change((list) => save(list, task, patchTodo(task.ics, changed)))) forgetReminders(task.uid)
  }

  async function remove(task: ApiTask, steps: ApiTask[]) {
    const what = steps.length ? ` and its ${steps.length} step${steps.length > 1 ? 's' : ''}` : ''
    if (!confirm(`Delete “${task.summary || '(no title)'}”${what}?`)) return
    await change(async (list) => {
      for (const t of [task, ...steps]) {
        const r = await TasksAPI.remove(list, t, account, t === task ? undefined : task.href)
        retire(list, t)
        if (r.queued) say(QUEUED_NOTE)
        forgetReminders(t.uid)
      }
    })
  }

  async function newList(e: SubmitEvent) {
    e.preventDefault()
    const name = listName.trim()
    if (!name || busy) return
    busy = true
    try {
      const r = await TasksAPI.createList(name, account)
      listName = ''
      current = r.list.href
      tasks = []
      await loadLists()
    } catch (e) {
      say('Could not create the list: ' + messageOf(e), 6000)
    }
    busy = false
  }

  const refresh = () => { if (!busy) void loadLists() }

  onMount(() => {
    void loadLists()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  })
  onDestroy(() => { alive = false; loadSeq++ })
</script>

{#snippet row(task: ApiTask, isStep: boolean)}
  <div class="row" class:step={isStep} class:done={task.done}>
    <input type="checkbox" checked={task.done} disabled={busy} aria-label="Done: {task.summary || '(no title)'}" onclick={(e) => { e.preventDefault(); void toggle(task) }} />
    <button type="button" class="open" disabled={busy} onclick={() => open(task)}>
      <span class="title">{task.summary || '(no title)'}</span>
      {#if task.due}<span class="due" class:late={!task.done && overdue(task.due, Date.now())}>{dueLabel(task.due)}{task.rrule ? ' · repeats' : ''}</span>{/if}
    </button>
  </div>
{/snippet}

{#snippet group(nodes: TaskNode<ApiTask>[])}
  {#each nodes as node (node.task.href)}
    <li>
      {@render row(node.task, false)}
      {#each node.steps as s (s.href)}{@render row(s, true)}{/each}
    </li>
  {/each}
{/snippet}

<section class="tasks">
  <aside class="side">
    <h2>Task Lists</h2>
    <nav aria-label="Task lists">
      {#each lists as list (list.href)}
        <button type="button" class="item" class:active={current === list.href} aria-current={current === list.href} disabled={busy} onclick={() => selectList(list.href)}>{list.name}</button>
      {/each}
    </nav>
    {#if configured}
      <form class="new-list" onsubmit={newList}>
        <input aria-label="New list name" placeholder="New list" maxlength="200" bind:value={listName} />
        <button type="submit" class="icon-btn" aria-label="Create list" disabled={busy || !listName.trim()}><Icon name="add" /></button>
      </form>
    {/if}
  </aside>
  <div class="main-col">
    {#if offlineCopy}<p class="note" role="status">Offline — showing the copy on this computer</p>{/if}
    {#if err}<div class="err" role="alert">{err} <button type="button" onclick={() => loadLists()}>Retry</button></div>{/if}
    {#if !configured}
      <p class="hint">Add a CalDAV address to this account in Preferences to use tasks.</p>
    {:else if current}
      <form class="quick" onsubmit={quickAdd}>
        <input aria-label="New task" placeholder="Add a task" maxlength="500" bind:value={quick} />
        <button type="submit" disabled={busy || !quick.trim()}>Add</button>
      </form>
      <div class="body">
        {#if loading}
          <p class="hint">Loading…</p>
        {:else}
          <ul aria-label="Tasks">{@render group(tree.open)}</ul>
          {#if !tree.open.length && !err}<p class="hint">No open tasks.</p>{/if}
          {#if tree.done.length}
            <button type="button" class="toggle-done" aria-expanded={showDone} onclick={() => { showDone = !showDone }}>Completed ({tree.done.length})</button>
            {#if showDone}<ul aria-label="Completed tasks">{@render group(tree.done)}</ul>{/if}
          {/if}
          {#if skipped}<p class="hint">{skipped} tasks could not be shown.</p>{/if}
        {/if}
      </div>
    {:else if !loading && !err}
      <p class="hint">No task list on the server yet. Create one on the left.</p>
    {/if}
  </div>
</section>

{#if editing}
  <Dialog label="Task" onClose={closeEditor}>
    <form class="editor" onsubmit={submit} novalidate aria-busy={busy}>
      <label>Title<input readonly={busy} bind:value={form.summary} maxlength="500" /></label>
      <div class="pair">
        <label>Due date<input type="date" disabled={busy} bind:value={form.date} /></label>
        <label>Due time<input type="time" bind:value={form.time} disabled={busy || !form.date} /></label>
      </div>
      <div class="pair">
        <label>Repeat
          <select aria-label="Repeat" bind:value={form.freq} disabled={busy || !form.date}>
            <option value="">Never</option>
            <option value="DAILY">Daily</option>
            <option value="WEEKLY">Weekly</option>
            <option value="MONTHLY">Monthly</option>
            <option value="YEARLY">Yearly</option>
            {#if initial.freq === 'custom'}<option value="custom">As set elsewhere</option>{/if}
          </select>
        </label>
        {#if form.freq && form.freq !== 'custom'}
          <label>Repeat every<input type="number" disabled={busy} min="1" max="999" bind:value={form.interval} /></label>
        {/if}
      </div>
      <label>Reminder
        <select aria-label="Reminder" bind:value={form.reminder} disabled={busy || !form.date}>
          {#each reminderChoices(!form.time, form.reminder) as choice (choice.value)}
            <option value={choice.value}>{choice.value === 0 ? 'When due' : choice.label}</option>
          {/each}
        </select>
      </label>
      <label>Notes<textarea readonly={busy} bind:value={form.notes} rows="3"></textarea></label>
      {#if !tasks.some((t) => t.uid === editing.parent)}
        <fieldset>
          <legend>Steps</legend>
          {#each editingSteps as s (s.href)}
            <div class="step-row">
              <input type="checkbox" checked={s.done} disabled={busy} aria-label="Step done: {s.summary}" onclick={(e) => { e.preventDefault(); void toggle(s) }} />
              <span class:struck={s.done}>{s.summary}</span>
              <button type="button" class="icon-btn" aria-label="Delete step {s.summary}" disabled={busy} onclick={() => remove(s, [])}><Icon name="trash" /></button>
            </div>
          {/each}
          <div class="step-row">
            <input class="step-input" disabled={busy} aria-label="New step" placeholder="Add a step" maxlength="500" bind:value={step} onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addStep() } }} />
            <button type="button" disabled={busy || !step.trim()} onclick={addStep}>Add step</button>
          </div>
        </fieldset>
      {/if}
      <div class="actions">
        <button type="button" class="danger" disabled={busy} onclick={() => opened && remove(opened, editingSteps)}>Delete</button>
        <span class="spacer"></span>
        <button type="button" disabled={busy} onclick={closeEditor}>Cancel</button>
        <button type="submit" class="primary" disabled={busy}>Save</button>
      </div>
    </form>
  </Dialog>
{/if}

<style>
  .tasks { display: flex; flex: 1; overflow: hidden; height: 100%; }
  .side { width: 220px; flex: none; display: flex; flex-direction: column; padding: 12px 8px; overflow-y: auto; background: var(--color-sidebar); border-right: 1px solid var(--color-border); }
  .side h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.6px; color: var(--color-text-secondary); margin: 0 4px 8px; }
  .item { display: block; width: 100%; padding: 7px 8px; margin-bottom: 2px; border: none; border-radius: 6px; background: transparent; color: var(--color-text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .item:hover { background: var(--color-hover); }
  .item.active { background: var(--color-selected); font-weight: 500; }
  .new-list, .quick { display: flex; gap: 6px; }
  .new-list { margin-top: 8px; }
  .new-list input { min-width: 0; flex: 1; }
  .main-col { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--color-bg); }
  .quick { padding: 12px 16px; border-bottom: 1px solid var(--color-border); }
  .quick input { flex: 1; min-width: 0; }
  input:not([type='checkbox']), select, textarea { padding: 8px 10px; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg); color: var(--color-text); font: inherit; font-size: 13px; }
  button:not(.item, .open, .toggle-done) { padding: 8px 14px; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-bg-secondary); color: var(--color-text); font: inherit; font-size: 13px; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  .body { flex: 1; overflow-y: auto; padding: 6px 10px; }
  ul { list-style: none; margin: 0; padding: 0; }
  .row { display: flex; align-items: center; gap: 10px; padding: 6px 8px; border-radius: 8px; }
  .row:hover { background: var(--color-hover); }
  .row.step { padding-left: 36px; }
  .open { flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 0; border: none; background: transparent; color: var(--color-text); font: inherit; text-align: left; cursor: pointer; }
  .title { font-size: 14px; overflow-wrap: anywhere; }
  .done .title, .struck { text-decoration: line-through; color: var(--color-text-secondary); }
  .due { font-size: 12px; color: var(--color-text-secondary); }
  .due.late { color: var(--color-danger); }
  .toggle-done { margin: 10px 8px 4px; padding: 0; border: none; background: transparent; color: var(--color-accent); font: inherit; font-size: 13px; cursor: pointer; }
  .hint { text-align: center; color: var(--color-text-secondary); font-size: 13px; padding: 24px 16px; }
  .note { margin: 0; padding: 6px 16px; font-size: 12px; text-align: center; color: var(--color-text-secondary); background: var(--color-bg-secondary); border-bottom: 1px solid var(--color-border); }
  .err { display: flex; gap: 12px; align-items: center; justify-content: space-between; padding: 10px 18px; font-size: 13px; background: var(--danger-bg); color: var(--color-danger); }
  .editor label { display: flex; flex-direction: column; gap: 4px; flex: 1; margin-bottom: 10px; font-size: 12px; font-weight: 600; color: var(--color-text-secondary); }
  .pair { display: flex; gap: 8px; }
  fieldset { border: none; margin: 0 0 12px; padding: 0; }
  legend { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); }
  .step-row { display: flex; align-items: center; gap: 8px; margin-top: 6px; font-size: 13px; }
  .step-row span, .step-input { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .actions { display: flex; gap: 8px; }
  .spacer { flex: 1; }
  .actions .primary { background: var(--color-accent); color: var(--color-on-accent); border-color: var(--color-accent); }
  .actions .danger { background: transparent; color: var(--color-danger); border-color: var(--color-danger); }
  @media (max-width: 640px) {
    .tasks { flex-direction: column; }
    .side { width: auto; max-height: 35%; border-right: none; border-bottom: 1px solid var(--color-border); }
  }
</style>
