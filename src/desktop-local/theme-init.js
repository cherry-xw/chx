// A blocking, local script: restore the shared theme before the first paint,
// without an inline-script exception to the host's CSP.
;(() => {
  let preference = 'system'
  let palette = 'cobalt'
  try {
    preference = localStorage.getItem('chery-theme') || 'system'
    const saved = localStorage.getItem('chery-palette')
    if (['cobalt', 'terracotta', 'wine'].includes(saved)) palette = saved
  } catch { /* The current page remains usable without storage. */ }
  const dark = preference === 'dark' || (preference !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  document.documentElement.dataset.palette = palette
})()
