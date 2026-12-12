import {
  ENABLED_ORIGINS_KEY,
  getEnabledOrigins,
  hostPermission,
  mergeRequestOrigin,
  parseOrigin,
} from './origins'
import './settings.css'

const connect = document.querySelector<HTMLButtonElement>('#connect-current')!
const form = document.querySelector<HTMLFormElement>('#add-origin')!
const address = document.querySelector<HTMLInputElement>('#origin-input')!
const list = document.querySelector<HTMLUListElement>('#origin-list')!
const empty = document.querySelector<HTMLParagraphElement>('#empty')!
const status = document.querySelector<HTMLParagraphElement>('#status')!

let currentOrigin: string | null = null
let busy = false

function showStatus(message: string, error = false) {
  status.textContent = message
  status.classList.toggle('error', error)
}

async function updateOrigins() {
  const origins = await getEnabledOrigins()
  connect.hidden = !currentOrigin || origins.includes(currentOrigin)
  empty.hidden = origins.length > 0
  list.replaceChildren(...origins.map(origin => {
    const item = document.createElement('li')
    const host = document.createElement('span')
    host.textContent = origin
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = 'Remove'
    remove.setAttribute('aria-label', `Remove ${origin}`)
    remove.addEventListener('click', () => void runAction(async () => {
      await requestChange('remove-origin', origin)
      showStatus(`Removed ${origin}.`)
    }))
    item.append(host, remove)
    return item
  }))
}

async function requestChange(type: 'add-origin' | 'remove-origin', origin: string) {
  const response = await chrome.runtime.sendMessage({ type, origin }) as
    { ok: true } | { ok: false; error: string } | undefined
  if (!response?.ok) throw new Error(response?.error ?? 'Could not change GitLab access.')
}

async function addOrigin(origin: string) {
  // The permission request must run directly from the click or submit gesture.
  const allowed = await chrome.permissions.request({ origins: [hostPermission(origin)] })
  if (!allowed) {
    showStatus('Chrome access was declined.', true)
    return
  }
  await requestChange('add-origin', origin)
  address.value = ''
  showStatus(`Enabled on ${origin}.`)
}

async function runAction(action: () => Promise<void>) {
  if (busy) return
  busy = true
  document.querySelector('main')?.setAttribute('aria-busy', 'true')
  showStatus('')
  try {
    await action()
    await updateOrigins()
  } catch (error) {
    showStatus(error instanceof Error ? error.message : 'Could not change GitLab access.', true)
  } finally {
    busy = false
    document.querySelector('main')?.removeAttribute('aria-busy')
  }
}

connect.addEventListener('click', () => {
  const origin = currentOrigin
  if (origin) void runAction(() => addOrigin(origin))
})

form.addEventListener('submit', event => {
  event.preventDefault()
  const origin = parseOrigin(address.value)
  if (!origin) {
    showStatus('Enter an HTTPS origin such as https://gitlab.example.com.', true)
    address.focus()
    return
  }
  void runAction(() => addOrigin(origin))
})

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  currentOrigin = mergeRequestOrigin(tab?.url)
  await updateOrigins()
}

function showLoadError() {
  showStatus('Could not load GitLab settings.', true)
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[ENABLED_ORIGINS_KEY]) void updateOrigins().catch(showLoadError)
})
void initialize().catch(showLoadError)
