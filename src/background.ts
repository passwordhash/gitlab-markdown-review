import {
  ENABLED_ORIGINS_KEY,
  TOGGLE_VIEW_MESSAGE,
  getEnabledOrigins,
  hostPermission,
  mergeRequestMatch,
  mergeRequestOrigin,
  parseOrigin,
} from './origins'

const scriptId = 'gitlab-markdown-review'
const contentJs = ['content.js']
const contentCss = ['content.css']
let pending = Promise.resolve()

function enqueue(operation: () => Promise<void>): Promise<void> {
  const result = pending.then(operation)
  pending = result.catch(() => {})
  return result
}

async function setEnabledOrigins(origins: string[]) {
  await chrome.storage.local.set({ [ENABLED_ORIGINS_KEY]: origins })
}

async function syncRegistration(origins: string[]) {
  const matches = [...new Set(origins.map(mergeRequestMatch))].sort()
  const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] })
  if (!matches.length) {
    if (registered) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] })
  } else if (!registered) {
    await chrome.scripting.registerContentScripts([{
      id: scriptId,
      matches,
      js: contentJs,
      css: contentCss,
      runAt: 'document_idle',
      persistAcrossSessions: true,
    }])
  } else if ([...(registered.matches ?? [])].sort().join('\n') !== matches.join('\n')) {
    await chrome.scripting.updateContentScripts([{ id: scriptId, matches, js: contentJs, css: contentCss }])
  }
}

async function hasHostPermission(origin: string): Promise<boolean> {
  return chrome.permissions.contains({ origins: [hostPermission(origin)] })
}

async function releaseHostIfUnused(origin: string, remaining: string[]) {
  const permission = hostPermission(origin)
  if (!remaining.some(item => hostPermission(item) === permission)) {
    await chrome.permissions.remove({ origins: [permission] })
  }
}

async function reconcilePermissions() {
  const stored = await getEnabledOrigins()
  const permissions = await Promise.all(stored.map(hasHostPermission))
  const granted = stored.filter((_origin, index) => permissions[index])
  if (granted.length !== stored.length) {
    await setEnabledOrigins(granted)
    await chrome.storage.local.remove(stored
      .filter((_origin, index) => !permissions[index])
      .map(origin => `viewMode:${origin}`))
  }
  await syncRegistration(granted)
}

async function injectOpenMergeRequests(origin: string) {
  const tabs = await chrome.tabs.query({ url: mergeRequestMatch(origin) })
  await Promise.allSettled(tabs.map(async tab => {
    if (tab.id === undefined || mergeRequestOrigin(tab.url) !== origin) return
    const target = { tabId: tab.id }
    await chrome.scripting.insertCSS({ target, files: contentCss })
    await chrome.scripting.executeScript({ target, files: contentJs })
  }))
}

async function addOrigin(origin: string) {
  if (!await hasHostPermission(origin)) {
    throw new Error('Chrome did not grant access to this GitLab.')
  }
  const previous = await getEnabledOrigins()
  if (previous.includes(origin)) return

  const origins = [...previous, origin]
  await setEnabledOrigins(origins)
  try {
    await syncRegistration(origins)
  } catch (error) {
    await setEnabledOrigins(previous)
    await syncRegistration(previous).finally(() => releaseHostIfUnused(origin, previous))
    throw error
  }
  // Tabs already open before registration need an explicit injection.
  await injectOpenMergeRequests(origin)
}

async function removeOrigin(origin: string) {
  const stored = await getEnabledOrigins()
  const remaining = stored.filter(item => item !== origin)
  if (remaining.length === stored.length) return

  await setEnabledOrigins(remaining)
  try {
    await chrome.storage.local.remove(`viewMode:${origin}`)
    await syncRegistration(remaining)
  } finally {
    await releaseHostIfUnused(origin, remaining)
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('settings.html')
    || !message || typeof message !== 'object'
    || !('type' in message) || !('origin' in message) || typeof message.origin !== 'string') {
    return
  }

  const { type, origin } = message
  if ((type !== 'add-origin' && type !== 'remove-origin') || parseOrigin(origin) !== origin) return
  const operation = type === 'add-origin' ? addOrigin : removeOrigin
  void enqueue(() => operation(origin)).then(
    () => respond({ ok: true }),
    (error: unknown) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) }),
  )
  return true
})

async function toggleInActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  const origin = mergeRequestOrigin(tab?.url)
  if (tab?.id === undefined || !origin
    || !(await getEnabledOrigins()).includes(origin) || !await hasHostPermission(origin)) {
    return
  }
  await chrome.tabs.sendMessage(tab.id, { type: TOGGLE_VIEW_MESSAGE })
}

chrome.commands.onCommand.addListener(command => {
  if (command === 'toggle-view') void toggleInActiveTab().catch(() => {})
})

function refreshPermissions() {
  void enqueue(reconcilePermissions).catch(error => console.error('GitLab host registration failed', error))
}

chrome.runtime.onInstalled.addListener(refreshPermissions)
chrome.runtime.onStartup.addListener(refreshPermissions)
chrome.permissions.onRemoved.addListener(refreshPermissions)
