export function androidTiming(env) {
  const setting = env.LEOPOSTA_SOFTWARE_EMULATOR
  if (setting === undefined) return { mode: 'default', args: [], timeout: ms => ms }
  if (setting !== '1') throw Error('LEOPOSTA_SOFTWARE_EMULATOR must be 1 or unset')
  if (env.CI || env.GITHUB_ACTIONS) throw Error('Software emulator timing is for local tests only')
  return {
    mode: 'software',
    args: ['-e', 'leopostaEmulator', 'software'],
    timeout: ms => ms * 2,
  }
}
