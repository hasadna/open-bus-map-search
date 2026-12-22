const STORAGE_KEY = 'duckdbDataLayer'

/** Opt-in, per browser. Reload after switching: queries already cached in the page keep the
 *  answers they got from the other source. */
export function isDuckdbDataLayerSelected() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

export function setDuckdbDataLayerSelected(selected: boolean) {
  if (selected) localStorage.setItem(STORAGE_KEY, 'true')
  else localStorage.removeItem(STORAGE_KEY)
}
