import type { IconName } from './icons'

export interface MenuItem {
  label: string
  icon?: IconName
  action?: () => void
  danger?: boolean
  divider?: boolean
  accel?: string
}
