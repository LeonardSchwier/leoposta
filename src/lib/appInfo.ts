export const APP_VERSION: string = import.meta.env.VITE_LEOPOSTA_VERSION || ''
export const APP_BUILD: string = import.meta.env.VITE_LEOPOSTA_BUILD || ''
export const APP_REPO = 'https://github.com/LeonardSchwier/leoposta'

export function versionLabel(version: string, build: string): string {
  return build ? `${version} (${build})` : version
}
