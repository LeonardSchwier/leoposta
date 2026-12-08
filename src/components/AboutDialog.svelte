<script lang="ts">
  import Dialog from './Dialog.svelte'
  import { APP_BUILD, APP_REPO, APP_VERSION, versionLabel } from '../lib/appInfo'

  let { onClose }: { onClose: () => void } = $props()

  const links = [
    { label: 'Website', href: APP_REPO },
    { label: 'Report an Issue', href: `${APP_REPO}/issues` },
    { label: 'Third-Party Notices', href: `${APP_REPO}/blob/main/THIRD_PARTY_NOTICES.md` },
  ]
</script>

<Dialog label="About Leoposta" showTitle={false} {onClose} class="about-dialog">
  <div class="hero">
    <img class="app-icon" src="/icon-192.png" alt="" width="128" height="128" />
    <h2>Leoposta</h2>
    <p class="tagline">Mail, calendar and contacts for IMAP, SMTP and DAV</p>
    <span class="version numeric" data-testid="app-version">{versionLabel(APP_VERSION, APP_BUILD)}</span>
  </div>
  <ul class="boxed-list">
    {#each links as l (l.href)}
      <li><a class="row" href={l.href} target="_blank" rel="noopener noreferrer">{l.label}</a></li>
    {/each}
  </ul>
  <p class="legal">Leoposta is free software under the MIT License.</p>
  <p class="legal">Adwaita icons by the GNOME Project, CC-BY-SA-3.0-US. Icons from the GNOME Icon Development Kit, CC0-1.0.</p>
</Dialog>

<style>
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 6px;
    margin-bottom: 24px;
  }
  .app-icon { width: 128px; height: 128px; margin-bottom: 6px; }
  h2 { margin: 0; font-size: 20pt; font-weight: 800; }
  .tagline { margin: 0; color: var(--color-text-secondary); }
  .version {
    margin-top: 6px;
    padding: 3px 10px;
    border-radius: 9999px;
    background: color-mix(in srgb, var(--accent-bg-color, var(--color-accent)) 10%, transparent);
    color: var(--accent-color, var(--color-accent));
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .boxed-list {
    list-style: none;
    margin: 0 0 18px;
    padding: 0;
    background: var(--card-bg-color, var(--color-bg));
    border-radius: var(--card-radius, 12px);
    box-shadow: var(--card-shadow, 0 0 0 1px var(--color-border));
    overflow: hidden;
  }
  li + li { box-shadow: inset 0 1px var(--card-shade-color, var(--color-border)); }
  .row {
    display: flex;
    align-items: center;
    min-height: 50px;
    padding: 0 12px;
    color: inherit;
    text-decoration: none;
  }
  .row:hover { background: color-mix(in srgb, currentColor 3%, transparent); }
  .legal {
    margin: 0 0 6px;
    text-align: center;
    font-size: 83.33%;
    color: var(--color-text-secondary);
  }
</style>
