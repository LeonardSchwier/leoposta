<script lang="ts">
  import Toast, { type ToastAction } from '../components/Toast.svelte'
  let message = $state('')
  let action = $state<ToastAction | null>(null)
  let secondary = $state<ToastAction | null>(null)
  let progressMs = $state(0)
  let dismissed = $state(0)
  export function setMessage(m: string, a: ToastAction | null = null, b: ToastAction | null = null, ms = 0) {
    message = m
    action = a
    secondary = b
    progressMs = ms
  }
  export function dismissals() {
    return dismissed
  }
</script>

<Toast {message} {action} {secondary} {progressMs} onDismiss={() => { dismissed++; message = ''; action = null; secondary = null }} />
