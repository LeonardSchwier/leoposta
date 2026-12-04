<script lang="ts">
  import Toast from '../components/Toast.svelte'
  let message = $state('')
  export function setMessage(m: string) {
    message = m
  }
</script>

<Toast {message} />
