<script lang="ts">
  // The app's one toast. It slides in (200 ms) and, when the message is
  // cleared, fades out (120 ms) instead of vanishing mid-read. While it fades
  // it is no longer the status: no role, no test id, aria-hidden. Under
  // prefers-reduced-motion it goes at once. It never takes pointer events.
  import { untrack } from 'svelte'
  import { MOTION, exitDuration } from '../lib/motion'

  let { message = '' }: { message?: string } = $props()

  let shown = $state('')
  let leaving = $state(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  $effect(() => {
    const m = message
    untrack(() => {
      clearTimeout(timer)
      timer = undefined
      if (m) {
        shown = m
        leaving = false
        return
      }
      if (!shown) return
      const ms = exitDuration(MOTION.exit)
      if (ms === 0) {
        shown = ''
        leaving = false
        return
      }
      leaving = true
      timer = setTimeout(() => {
        shown = ''
        leaving = false
        timer = undefined
      }, ms)
    })
  })
  $effect(() => () => clearTimeout(timer))
</script>

{#if shown}
  <div
    class="toast"
    class:leaving
    data-testid={leaving ? undefined : 'toast'}
    role={leaving ? undefined : 'status'}
    aria-hidden={leaving ? 'true' : undefined}
  >{shown}</div>
{/if}

<style>
  .toast {
    position: fixed;
    bottom: 28px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--color-text);
    color: var(--color-bg);
    padding: 10px 20px;
    border-radius: var(--radius-sm);
    font-size: 13px;
    font-weight: 500;
    box-shadow: 0 8px 24px rgba(0,0,0,0.25);
    animation: toast-in var(--motion-toast) var(--ease-out);
    z-index: 200;
    max-width: 90vw;
    /* A status message, not a control: clicks go to what is underneath
       (it sits over the compose/message action bars for seconds). */
    pointer-events: none;
  }
  .toast.leaving {
    animation: toast-out var(--motion-exit) var(--ease-out) forwards;
  }
</style>
