<script lang="ts">
  import Toast, { type ToastAction } from '../components/Toast.svelte'
  let message = $state('')
  let action = $state<ToastAction | null>(null)
  let dismissed = $state(0)
  export function setMessage(m: string, a: ToastAction | null = null) {
    message = m
    action = a
  }
  export function dismissals() {
    return dismissed
  }
</script>

<Toast {message} {action} onDismiss={() => { dismissed++; message = ''; action = null }} />
