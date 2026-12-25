import { mount } from 'svelte'
import App from './App.svelte'
import '@leonardschwier/leoforma/fonts.css'
import '@leonardschwier/leoforma/tokens.css'
import './app.css'
import './styles/settings.css'
import './styles/gnome.css'
import './styles/macos.css'
import { startPlatform } from './lib/shell'

startPlatform()

const app = mount(App, {
  target: document.getElementById('app')!
})

export default app
