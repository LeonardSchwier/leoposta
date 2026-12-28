export function linkPreview(content: HTMLElement) {
  const box = document.createElement('div')
  box.className = 'mail-link-preview'
  box.dataset.testid = 'link-preview'
  box.dir = 'ltr'
  let active: HTMLAnchorElement | null = null
  const observer = new MutationObserver(() => {
    if (!active || !content.contains(active)) hide()
  })

  function hide() {
    observer.disconnect()
    active = null
    box.remove()
  }

  function show(event: Event) {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!(link instanceof HTMLAnchorElement) || !content.contains(link)) return
    if (!['http:', 'https:', 'mailto:'].includes(link.protocol)) return
    active = link
    box.textContent = link.href
    document.body.append(box)
    observer.observe(content, { childList: true, subtree: true })
  }

  const controller = new AbortController()
  const options = { signal: controller.signal }
  content.addEventListener('mouseover', show, options)
  content.addEventListener('focusin', show, options)
  content.addEventListener('mouseout', hide, options)
  content.addEventListener('focusout', hide, options)
  content.addEventListener('click', hide, options)
  window.addEventListener('blur', hide, options)
  return () => {
    controller.abort()
    hide()
  }
}
