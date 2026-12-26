import { mount } from 'svelte'
import App from './App.svelte'
import SignIn from './components/SignIn.svelte'
import '@leonardschwier/leoforma/fonts.css'
import '@leonardschwier/leoforma/tokens.css'
import './app.css'
import './styles/settings.css'
import './styles/gnome.css'
import './styles/macos.css'
import { installGnomeAccents } from './lib/gnomeAccent'
import { startPlatform } from './lib/shell'
import { hasSession } from './lib/session'

startPlatform()
installGnomeAccents(document)

const target = document.getElementById('app')!

void hasSession().then((signedIn) => {
  if (signedIn) mount(App, { target })
  else mount(SignIn, { target, props: { onSignedIn: () => location.reload() } })
})
