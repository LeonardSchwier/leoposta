<script lang="ts">
  import { dueReminders, type Reminder } from '../lib/reminders'
  import Icon from './Icon.svelte'

  function when(r: Reminder): string {
    const date = new Date(r.startMs)
    const day = date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    return r.allDay ? day : `${day}, ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
  }

  function dismiss(key: string) {
    dueReminders.update((list) => list.filter((r) => r.key !== key))
  }
</script>

{#if $dueReminders.length}
  <section class="reminders" aria-label="Reminders" aria-live="polite">
    {#each $dueReminders.slice(0, 5) as reminder (reminder.key)}
      <div class="reminder">
        <Icon name="schedule" />
        <div class="text"><strong>{reminder.title}</strong><span>{when(reminder)}</span></div>
        <button type="button" onclick={() => dismiss(reminder.key)}>Dismiss</button>
      </div>
    {/each}
    {#if $dueReminders.length > 5}
      <div class="reminder"><div class="text">{$dueReminders.length - 5} more reminders</div><button type="button" onclick={() => dueReminders.set([])}>Dismiss all</button></div>
    {/if}
  </section>
{/if}

<style>
  .reminders { position: fixed; top: 12px; right: 12px; z-index: 1100; display: flex; flex-direction: column; gap: 8px; width: min(360px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto; }
  .reminder { display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border); border-radius: 12px; box-shadow: 0 6px 24px rgb(0 0 0 / 18%); }
  .text { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow-wrap: anywhere; }
  .text span { font-size: 13px; color: var(--color-text-secondary); }
  button { min-height: 32px; padding: 0 12px; border: 1px solid var(--color-border); border-radius: var(--button-radius, 9px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
</style>
