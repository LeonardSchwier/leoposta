<script lang="ts">
  import type { Meeting } from '../lib/meeting'

  let { meeting }: { meeting: Meeting } = $props()

  const hostId = $props.id()

  function keepOwnClick(el: HTMLElement) {
    const stop = (e: Event) => e.stopPropagation()
    el.addEventListener('click', stop)
    el.addEventListener('auxclick', stop)
    return () => { el.removeEventListener('click', stop); el.removeEventListener('auxclick', stop) }
  }
</script>

<p class="join">
  <a class="go" href={meeting.url} target="_blank" rel="noopener noreferrer" title={meeting.url} aria-describedby={hostId} {@attach keepOwnClick}>Join {meeting.service}</a>
  <span class="host" id={hostId}>{meeting.host}</span>
</p>

<style>
  .join { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 4px 0 0; min-width: 0; }
  .join a.go {
    display: inline-flex;
    align-items: center;
    min-height: 30px;
    padding: 0 14px;
    border-radius: var(--button-radius, 8px);
    background: var(--color-accent);
    color: var(--color-on-accent, #fff);
    font-size: 13px;
    font-weight: 700;
    text-decoration: none;
  }
  .join a.go:hover { background: var(--color-accent-hover); }
  .host { font-size: 12px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
</style>
