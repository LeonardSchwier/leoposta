<script lang="ts" module>
  export interface ToastAction {
    label: string
    run: () => void
  }
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import type { Attachment } from 'svelte/attachments'
  import { after, cancelAfter, type TimerHandle } from '../lib/debounce'
  import { MOTION, exitDuration } from '../lib/motion'
  import Icon from './Icon.svelte'

  let { message = '', action = null, secondary = null, progressMs = 0, onDismiss = undefined }: {
    message?: string
    action?: ToastAction | null
    secondary?: ToastAction | null
    progressMs?: number
    onDismiss?: () => void
  } = $props()

  let used = false
  function run(chosen: ToastAction | null) {
    if (used || !chosen) return
    used = true
    chosen.run()
    onDismiss?.()
  }

  let shown = $state('')
  let leaving = $state(false)
  let timer: TimerHandle | undefined

  const follow: Attachment = () => {
    const m = message
    untrack(() => {
      cancelAfter(timer)
      timer = undefined
      if (m) {
        shown = m
        leaving = false
        used = false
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
      timer = after(ms, () => {
        shown = ''
        leaving = false
        timer = undefined
      })
    })
  }
  onDestroy(() => cancelAfter(timer))
</script>

<div class="toast-host" {@attach follow}></div>
{#if shown}
  <div
    class="toast"
    class:leaving
    data-testid={leaving ? undefined : 'toast'}
    role={leaving ? undefined : 'status'}
    aria-hidden={leaving ? 'true' : undefined}
  ><span class="toast-title">{shown}</span>{#if !leaving}{#if action}<button type="button" class="toast-action" onclick={() => run(action)}>{action.label}</button>{/if}{#if secondary}<button type="button" class="toast-action" onclick={() => run(secondary)}>{secondary.label}</button>{/if}<button type="button" class="toast-close" aria-label="Close notification" title="Close" onclick={() => onDismiss?.()}><Icon name="close" /></button>{/if}{#if progressMs > 0 && !leaving}{#key shown}<span class="toast-progress" aria-hidden="true" style:animation-duration={`${progressMs}ms`}></span>{/key}{/if}</div>
{/if}

<style>
  .toast-host { display: none; }
  .toast {
    position: fixed;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    min-height: 46px;
    max-width: calc(100vw - 24px);
    padding: 6px 6px 6px 18px;
    background: var(--toast-bg-color, #505053);
    color: var(--toast-fg-color, #ffffff);
    border-radius: 9999px;
    box-shadow: var(--toast-shadow, 0 8px 24px rgba(0,0,0,0.25));
    animation: toast-in var(--motion-toast) var(--ease-out);
    z-index: 200;
    pointer-events: none;
  }
  .toast {
    overflow: hidden;
  }
  .toast-progress {
    position: absolute;
    left: 18px;
    right: 18px;
    bottom: 4px;
    height: 2px;
    border-radius: 1px;
    background: rgb(255 255 255 / 0.55);
    transform-origin: left center;
    animation-name: toast-countdown;
    animation-timing-function: linear;
    animation-fill-mode: forwards;
  }
  @keyframes toast-countdown {
    from { transform: scaleX(1); }
    to { transform: scaleX(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .toast-progress { animation: none; }
  }
  .toast-title {
    padding: 0 6px 0 0;
    overflow-wrap: anywhere;
  }
  .toast button {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    border: none;
    color: inherit;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
    background: transparent;
  }
  .toast-action {
    min-height: 34px;
    padding: 0 12px;
    border-radius: 9999px;
  }
  .toast-close {
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 50%;
  }
  .toast button:hover { background: rgb(255 255 255 / 0.1); }
  .toast button:active { background: rgb(255 255 255 / 0.2); }
  .toast button:focus-visible { outline: 2px solid rgb(255 255 255 / 0.6); outline-offset: -2px; }
  .toast.leaving {
    animation: toast-out var(--motion-exit) var(--ease-out) forwards;
  }
</style>
