export const ENABLED_ORIGINS_KEY = 'enabledOrigins'
export const TOGGLE_VIEW_MESSAGE = 'gitlab-markdown-review:toggle'

function isHttpsServer(url: URL): boolean {
  return url.protocol === 'https:' && !url.username && !url.password && !url.hostname.includes('*')
}

export function parseOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (isHttpsServer(url) && url.pathname === '/' && !url.search && !url.hash) {
      return url.origin
    }
  } catch {
    return null
  }
  return null
}

export function mergeRequestOrigin(value: string | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    if (isHttpsServer(url)
      && /^(?:\/[^/]+)+\/-\/merge_requests\/\d+(?:\/|$)/.test(url.pathname)) {
      return url.origin
    }
  } catch {
    return null
  }
  return null
}

export function hostPermission(origin: string): string {
  return `https://${new URL(origin).hostname}/*`
}

export function mergeRequestMatch(origin: string): string {
  return `https://${new URL(origin).hostname}/*/-/merge_requests/*`
}

export async function getEnabledOrigins(): Promise<string[]> {
  const { [ENABLED_ORIGINS_KEY]: stored } = await chrome.storage.local.get(ENABLED_ORIGINS_KEY)
  if (!Array.isArray(stored)) return []
  return stored.filter((origin): origin is string =>
    typeof origin === 'string' && parseOrigin(origin) === origin)
}
