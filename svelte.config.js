const acceptedWarnings = {
  'src/components/Compose.svelte': ['a11y_click_events_have_key_events', 'a11y_autofocus'],
  'src/components/MessageView.svelte': ['a11y_click_events_have_key_events', 'a11y_no_static_element_interactions', 'a11y_autofocus']
}

export default {
  compilerOptions: {
    warningFilter: (warning) => {
      const file = (warning.filename ?? '').replace(/\\/g, '/')
      const entry = Object.entries(acceptedWarnings).find(([path]) => file.endsWith(path))
      return !entry || !entry[1].includes(warning.code)
    }
  }
}
