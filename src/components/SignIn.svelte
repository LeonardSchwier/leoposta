<script lang="ts">
  import StatusPage from './StatusPage.svelte'
  import { signIn, takeLinkToken, tokenFrom, type SignInResult } from '../lib/session'

  let { onSignedIn }: { onSignedIn: () => void } = $props()

  const PROBLEM: Record<Exclude<SignInResult, 'ok'>, string> = {
    wrong: 'This link is not valid. Print a new one and try again.',
    limited: 'Too many attempts. Wait one minute and try again.',
    unreachable: 'The Leoposta server does not answer. Check that it is running.'
  }

  let link = $state('')
  let busy = $state(false)
  let problem = $state('')

  async function submit(token: string) {
    if (busy || !token) return
    busy = true
    problem = ''
    const result = await signIn(token)
    busy = false
    if (result === 'ok') onSignedIn()
    else problem = PROBLEM[result]
  }
</script>

<svelte:window onhashchange={() => submit(takeLinkToken())} />

<main class="sign-in">
  <StatusPage icon="secure" title="Sign In to Leoposta" description="This browser needs your sign-in link once. Print it on the computer that runs Leoposta, then open it here or paste it below.">
    <dl>
      <dt>In the Leoposta folder</dt><dd><code>npm run -s link</code></dd>
      <dt>In a container</dt><dd><code>podman exec leoposta node server/link.js</code></dd>
    </dl>
    <form onsubmit={(e) => { e.preventDefault(); void submit(tokenFrom(link)) }}>
      <input type="password" aria-label="Sign-in link" placeholder="Sign-in link" autocomplete="off" bind:value={link} />
      <button type="submit" disabled={busy || !link.trim()}>Sign In</button>
    </form>
    {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  </StatusPage>
</main>

<style>
  .sign-in { display: flex; min-height: 100dvh; background: var(--color-bg); }
  dl { display: grid; grid-template-columns: auto auto; gap: 8px 14px; margin: 0; text-align: left; font-size: 13px; align-items: baseline; }
  dt { color: var(--color-text-secondary); }
  dd { margin: 0; }
  code { padding: 3px 7px; border-radius: 6px; background: color-mix(in srgb, currentColor 8%, transparent); font-family: var(--font-mono, monospace); user-select: all; -webkit-user-select: all; overflow-wrap: anywhere; }
  form { display: flex; gap: 8px; width: min(420px, 100%); margin-top: 8px; }
  input { flex: 1; min-width: 0; height: 34px; padding: 0 12px; box-sizing: border-box; border: 1px solid var(--color-border); border-radius: var(--button-radius, 9px); background: var(--color-surface); color: var(--color-text); font: inherit; }
  button { height: 34px; padding: 0 16px; border: none; border-radius: var(--button-radius, 9px); background: var(--color-accent); color: var(--color-on-accent); font: inherit; font-weight: 700; cursor: pointer; }
  button:hover:not(:disabled) { background: var(--color-accent-hover); }
  button:disabled { opacity: .5; cursor: default; }
  .problem { margin: 0; color: var(--color-danger); }
  @media (max-width: 480px) { dl { grid-template-columns: 1fr; gap: 4px; } dd + dt { margin-top: 8px; } }
</style>
