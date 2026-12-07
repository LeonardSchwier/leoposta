import { mount } from 'svelte'
import App from './App.svelte'
import '@leonardschwier/leoforma/fonts.css'
import '@leonardschwier/leoforma/tokens.css'
import './app.css'
import './styles/gnome.css'
import { startPlatform } from './lib/shell'

// Skin, colour scheme, accent, fonts and window state on <html> before the
// first paint (docs/design/native-ui.md §1).
startPlatform()

const app = mount(App, {
  target: document.getElementById('app')!
})

export default app
