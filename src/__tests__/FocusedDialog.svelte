<script lang="ts">
  import Dialog from '../components/Dialog.svelte'
  import { focusOnMount } from '../components/attach'
</script>

<Dialog label="Edit" onClose={() => {}}>
  <input {@attach focusOnMount} />
</Dialog>
