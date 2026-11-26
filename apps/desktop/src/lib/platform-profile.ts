import profiles from '../../platform-profiles.json' with { type: 'json' }
import { isMobileShell } from './api'

/** An Android build always uses its own profile. Browser fixtures can also emulate a mobile shell. */
export const platformProfile = () =>
  import.meta.env?.VITE_GLOSSA_PLATFORM === 'android' || isMobileShell()
    ? profiles.android
    : profiles.desktop
