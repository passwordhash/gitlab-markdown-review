import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deepLink, hosts, mrPath, registerFixtureRoutes } from './browser-fixture.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.GMR_PLAYWRIGHT_PATH ?? 'playwright');
const buildDir = fileURLToPath(new URL('../dist/', import.meta.url));
const timeout = 8_000;

let context;
let browser;
let appCode;
let appStyles;

function executablePath() {
  if (process.env.GMR_CHROME_PATH) return process.env.GMR_CHROME_PATH;
  for (const browser of ['chromium', 'google-chrome', 'chromium-browser']) {
    const result = spawnSync('which', [browser], { encoding: 'utf8' });
    if (!result.status && result.stdout.trim()) return result.stdout.trim();
  }
  return undefined;
}

before(async () => {
  const [manifestText, code, styles] = await Promise.all([
    readFile(join(buildDir, 'manifest.json'), 'utf8'),
    readFile(join(buildDir, 'content.js'), 'utf8'),
    readFile(join(buildDir, 'content.css'), 'utf8'),
  ]);
  appCode = code;
  appStyles = styles;
  const manifest = JSON.parse(manifestText);
  assert.ok(manifest.optional_host_permissions.includes('https://*/*'));
  assert.deepEqual(manifest.host_permissions ?? [], [], 'shipping package must not pregrant site access');
  assert.ok(manifest.commands['toggle-view'].description);
  assert.equal(manifest.commands['toggle-view'].suggested_key, undefined, 'Chrome reserves the profile key from extension command assignment');

  browser = await chromium.launch({
    executablePath: executablePath(),
    headless: true,
  });
  context = await browser.newContext();
  context.setDefaultTimeout(timeout);
  await registerFixtureRoutes(context);
});

after(async () => {
  if (browser) await browser.close();
});

// Exercise the shipping JS and CSS in Chromium's isolated world. This fixture
// stubs extension storage and message delivery. Chrome's install prompt and
// physical shortcut registration are covered separately in a manual pilot.
function initializeFixture(origins, css, platform) {
  if (!origins.includes(location.origin)) return;
  if (platform) Object.defineProperty(navigator, 'platform', { value: platform });
  const chromeApi = globalThis.chrome ??= {};
  chromeApi.storage = {
    local: {
      async get(keys) {
        return Object.fromEntries(keys.map((key) => {
          const value = key === 'enabledOrigins' ? origins : localStorage.getItem('gmr-fixture:' + key);
          return [key, value];
        }));
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) {
          localStorage.setItem('gmr-fixture:' + key, value);
          if (key.startsWith('viewMode:')) {
            const state = document.documentElement.dataset;
            state.fixtureModeWrites = String(Number(state.fixtureModeWrites ?? 0) + 1);
          }
        }
      },
    },
    onChanged: { addListener() {} },
  };
  chromeApi.runtime = {
    onMessage: {
      addListener(listener) {
        document.addEventListener('gmr-fixture-toggle', () => listener({ type: 'gitlab-markdown-review:toggle' }));
      },
    },
  };
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
}

function view(page) {
  return page.locator('[data-gmr-view]');
}

function compareToggle(page) {
  return page.getByRole('button', { name: 'Diff settings', exact: true });
}

function comparePanel(page) {
  return page.getByTestId('base-dropdown-menu');
}

function markdownCheckbox(page) {
  return comparePanel(page).getByRole('checkbox', { name: 'Markdown view', exact: true });
}

async function chooseNativeLayout(page, label) {
  await compareToggle(page).click();
  await comparePanel(page).getByRole('option', { name: label, exact: true }).click();
}

async function waitForView(page, markdown) {
  await page.locator(`[data-gmr-view][aria-pressed="${markdown}"]`).waitFor();
  await preview(handbook(page)).waitFor({ state: markdown ? 'visible' : 'hidden' });
}

async function modeWrites(page) {
  return page.evaluate(() => Number(document.documentElement.dataset.fixtureModeWrites ?? 0));
}

function file(page, path) {
  return page.locator(`.diff-file[data-path="${path}"], diff-file[data-fixture-path="${path}"]`);
}

function handbook(page) {
  return file(page, 'docs/handbook.md');
}

function reviewGuide(page) {
  return file(page, 'docs/review-guide.md');
}

function serviceChecks(page) {
  return file(page, 'docs/service-checks.md');
}

function preview(card) {
  return card.locator('[data-gmr-preview]');
}

function numberGutter(card, side, range) {
  return card.locator(`[data-gmr-range="${range}"][data-gmr-side="${side}"]`);
}

function plusForLine(card, side, range) {
  return numberGutter(card, side, range).locator('xpath=..').locator('[data-gmr-comment]');
}

async function navigateMr(page, origin, hash = '', platform = null) {
  await page.goto(`${origin}${mrPath}${hash}`);
  const session = await context.newCDPSession(page);
  try {
    const { frameTree } = await session.send('Page.getFrameTree');
    const { executionContextId } = await session.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'gitlab-markdown-browser-fixture',
    });
    const { exceptionDetails } = await session.send('Runtime.evaluate', {
      contextId: executionContextId,
      expression: `(${initializeFixture.toString()})(${JSON.stringify(hosts)}, ${JSON.stringify(appStyles)}, ${JSON.stringify(platform)});\n${appCode}`,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  } finally {
    await session.detach();
  }
  await view(page).waitFor({ state: 'visible' });
}

async function openMr(origin, hash = '', platform = null) {
  const page = await context.newPage();
  try {
    await navigateMr(page, origin, hash, platform);
  } catch (error) {
    await page.close();
    throw error;
  }
  return page;
}

async function toggleFromCommandBridge(page) {
  await page.evaluate(() => document.dispatchEvent(new Event('gmr-fixture-toggle')));
}

async function clickedAnchors(page) {
  return page.evaluate(() => window.nativeActions);
}

async function chooseChangedLine(page, nthComment, lineText) {
  const comments = handbook(page).locator('[data-gmr-comment]');
  await comments.nth(nthComment).click();
  await page.locator('[data-gmr-line]').filter({ hasText: lineText }).click();
}

async function clickLineRange(first, last) {
  await first.click();
  await last.click({ modifiers: ['Shift'] });
}

async function dragLineRange(page, first, last) {
  await last.scrollIntoViewIfNeeded();
  await first.scrollIntoViewIfNeeded();
  const [start, end] = await Promise.all([first.boundingBox(), last.boundingBox()]);
  assert.ok(start && end, 'both numbered gutter controls have a visible hit box');
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 });
  await page.mouse.up();
}

test('Unified switches all Markdown cards, preserves native files and collapse, and falls back per file', async () => {
  const page = await openMr(hosts[0]);
  try {
    const expandedMd = preview(handbook(page));
    const collapsed = file(page, 'docs/collapsed.md');
    const unavailable = file(page, 'docs/unavailable.md');
    const source = file(page, 'config.txt');

    await expandedMd.getByRole('heading', { name: 'Handbook' }).waitFor();
    assert.equal(await expandedMd.getAttribute('data-gmr-preview'), 'unified');
    assert.equal(await expandedMd.getByRole('table').count(), 2);
    assert.deepEqual(await expandedMd.getByText(/First (?:old|new) sentence/).allTextContents(), [
      'First old sentence\nSecond old sentence',
      'First new sentence\nSecond new sentence',
    ]);
    assert.equal(await collapsed.locator('[data-native-collapse]').getAttribute('aria-expanded'), 'false');
    assert.equal(await preview(collapsed).isVisible(), false);
    assert.equal(await preview(source).count(), 0);
    assert.equal(await source.locator('[data-native-grid]').isVisible(), true);
    assert.equal(await preview(unavailable).isVisible(), false);
    assert.equal(await unavailable.locator('[data-native-grid]').isVisible(), true);

    for (const [background, foreground] of [['rgb(255, 255, 255)', 'rgb(25, 28, 32)'], ['rgb(31, 31, 35)', 'rgb(251, 251, 251)']]) {
      await page.evaluate(([background, foreground]) => {
        document.documentElement.style.setProperty('--gl-background-color-default', background);
        document.documentElement.style.setProperty('--gl-text-color-default', foreground);
      }, [background, foreground]);
      assert.deepEqual(await expandedMd.evaluate((element) => {
        const styles = getComputedStyle(element);
        return [styles.backgroundColor, styles.color];
      }), [background, foreground]);
    }

    await collapsed.locator('[data-native-collapse]').click();
    await preview(collapsed).getByRole('heading', { name: 'Collapsed document' }).waitFor();
    await view(page).click();
    await expandedMd.waitFor({ state: 'hidden' });
    assert.equal(await preview(collapsed).isVisible(), false);
    assert.equal(await collapsed.locator('[data-native-collapse]').getAttribute('aria-expanded'), 'true');
    assert.equal(await handbook(page).locator('[data-native-grid]').isVisible(), true);

    await toggleFromCommandBridge(page);
    await expandedMd.getByRole('heading', { name: 'Handbook' }).waitFor();
    await preview(collapsed).getByRole('heading', { name: 'Collapsed document' }).waitFor();

    // A native diff refresh can invalidate the loaded source. Never leave a
    // stale preview active when the visible changed line no longer matches.
    await handbook(page).locator('[data-interop-type="new"][data-interop-line="4"] [data-testid="left-content"]')
      .evaluate((line) => { line.textContent = 'New text from a different diff version'; });
    await expandedMd.waitFor({ state: 'hidden' });
    assert.equal(await handbook(page).locator('[data-native-grid]').isVisible(), true);
    assert.equal(await preview(collapsed).isVisible(), true);
  } finally {
    await page.close();
  }
});

test('Split opens the exact native lines on both sides and retains a draft across View switches', async () => {
  const page = await openMr(hosts[1]);
  try {
    const card = handbook(page);
    await preview(card).getByText(/First new sentence/).waitFor();
    assert.equal(await preview(card).getAttribute('data-gmr-preview'), 'split');
    await chooseChangedLine(page, 0, 'Second old sentence');
    const draft = card.locator('[data-testid="notes-holder"] textarea').first();
    await draft.fill('Draft survives switching to Raw');
    assert.deepEqual(await clickedAnchors(page), [{ type: 'comment', file: 'docs/handbook.md', location: 'old:4' }]);
    assert.equal(await preview(card).isVisible(), true);
    assert.equal(await card.locator('[data-native-grid] .line_holder:visible').count(), 0);

    await view(page).click();
    await preview(card).waitFor({ state: 'hidden' });
    assert.equal(await draft.inputValue(), 'Draft survives switching to Raw');
    await view(page).click();
    await preview(card).getByText(/First new sentence/).waitFor();
    assert.equal(await draft.inputValue(), 'Draft survives switching to Raw');

    await chooseChangedLine(page, 1, 'Second new sentence');
    assert.deepEqual((await clickedAnchors(page)).filter(({ type }) => type === 'comment'), [
      { type: 'comment', file: 'docs/handbook.md', location: 'old:4' },
      { type: 'comment', file: 'docs/handbook.md', location: 'new:4' },
    ]);

    await card.locator('[data-gmr-thread]').first().click();
    await card.getByText('Existing GitLab comment').waitFor();
    assert.equal(await card.getByRole('button', { name: 'Reply' }).isVisible(), true);
    assert.equal(await card.getByRole('button', { name: 'Resolve thread' }).isVisible(), true);
    assert.deepEqual((await clickedAnchors(page)).filter(({ type }) => type === 'thread'), [
      { type: 'thread', file: 'docs/handbook.md', location: 'new:8' },
    ]);
  } finally {
    await page.close();
  }
});

test('native layout control switches the rendered layout and direct line links remain visible', async () => {
  const page = await openMr(hosts[0], deepLink);
  try {
    await handbook(page).getByText('Existing GitLab comment').waitFor();
    assert.equal(await handbook(page).locator(`[id="${deepLink.slice(1)}"]`).isVisible(), true);

    await page.goto('about:blank');
    await navigateMr(page, hosts[0]);
    await preview(handbook(page)).getByText(/First new sentence/).waitFor();
    await chooseNativeLayout(page, 'Side-by-side');
    await handbook(page).locator('[data-gmr-preview="split"]').getByText(/First new sentence/).waitFor();
    await chooseChangedLine(page, 1, 'Second new sentence');
    assert.deepEqual((await clickedAnchors(page)).filter(({ type }) => type === 'comment'), [
      { type: 'comment', file: 'docs/handbook.md', location: 'new:4' },
    ]);
  } finally {
    await page.close();
  }
});

test('Rapid Diffs uses the native hover-to-comment flow in Inline and Split', async () => {
  const page = await openMr(hosts[2]);
  try {
    const card = handbook(page);
    await preview(card).getByText(/First new sentence/).waitFor();
    await card.locator('td[data-position="new"] a[data-line-number="4"]').evaluate((link) => {
      link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      const toggle = document.querySelector('[data-new-discussion-toggle]');
      toggle.dataset.fixtureLocation = 'new:3-4';
      toggle.lineRange = { start: { new_line: 3 }, end: { new_line: 4 } };
    });
    await chooseChangedLine(page, 1, 'Second new sentence');
    await card.getByRole('textbox', { name: 'Write a comment' }).waitFor();
    assert.deepEqual(await clickedAnchors(page), [{ type: 'comment', file: 'docs/handbook.md', location: 'new:4' }]);

    await card.locator('[data-gmr-thread]').first().click();
    await card.getByText('Existing GitLab comment').waitFor();

    await chooseNativeLayout(page, 'Side-by-side');
    await card.locator('[data-gmr-preview="split"]').getByText(/First old sentence/).waitFor();
    await chooseChangedLine(page, 0, 'Second old sentence');
    await card.getByRole('textbox', { name: 'Write a comment' }).waitFor();
    assert.deepEqual(await clickedAnchors(page), [
      { type: 'comment', file: 'docs/handbook.md', location: 'new:4' },
      { type: 'thread', file: 'docs/handbook.md', location: 'new:8' },
      { type: 'comment', file: 'docs/handbook.md', location: 'old:4' },
    ]);
  } finally {
    await page.close();
  }
});

test('Rapid Diffs uses the displayed synthetic merge refs instead of the source-side MR refs', async () => {
  const page = await openMr(hosts[3]);
  try {
    await preview(handbook(page)).getByText(/Second synthetic new sentence/).waitFor();
    await chooseChangedLine(page, 1, 'Second synthetic new sentence');
    await handbook(page).getByRole('textbox', { name: 'Write a comment' }).waitFor();
    assert.deepEqual(await clickedAnchors(page), [{ type: 'comment', file: 'docs/handbook.md', location: 'new:4' }]);
  } finally {
    await page.close();
  }
});

test('Markdown gutter keeps numbers and plus on the left, with compact document whitespace and wrapping', async () => {
  const page = await openMr(hosts[0]);
  try {
    const guide = reviewGuide(page);
    const rendered = preview(guide);
    await rendered.getByRole('heading', { name: 'Deployment review guide' }).waitFor();
    const old = numberGutter(guide, 'old', '12');
    const current = numberGutter(guide, 'new', '12');
    const positions = await current.evaluate((number) => {
      const gutter = number.closest('.gmr-gutter');
      const plus = gutter?.querySelector('[data-gmr-comment]');
      const prose = gutter?.parentElement?.querySelector('.gmr-markdown');
      return {
        number: number.getBoundingClientRect().right,
        plus: plus?.getBoundingClientRect().right,
        prose: prose?.getBoundingClientRect().left,
      };
    });
    assert.match(await old.getAttribute('aria-label') ?? '', /old.*12|12.*old/i);
    assert.match(await current.textContent(), /12/);
    assert.ok(positions.number <= positions.prose && positions.plus <= positions.prose, 'gutter actions precede the document');
    assert.equal(await rendered.locator('pre').count(), 0, 'blank Markdown lines do not make ghost code boxes');

    const blanks = rendered.locator('.gmr-blank');
    assert.equal(await blanks.count(), 2, 'consecutive blank changes share a compact gutter entry on each side');
    assert.match(await numberGutter(guide, 'new', '13-14').textContent(), /13.*14/);
    assert.ok(await blanks.evaluateAll((cells) => cells.every((cell) => cell.getBoundingClientRect().height <= 24)), 'blank lines remain compact');

    await page.setViewportSize({ width: 540, height: 900 });
    await page.evaluate(() => { document.documentElement.dataset.fixtureScheme = 'dark'; });
    assert.equal(await rendered.evaluate((element) => getComputedStyle(element).backgroundColor), 'rgb(36, 37, 42)');
    const before = rendered.getByText(/^Begin with the canary environment/);
    assert.equal(await before.evaluate((paragraph) => paragraph.clientWidth >= paragraph.scrollWidth), true);
    assert.equal(await rendered.getByRole('heading', { name: 'Handoff' }).isVisible(), true);

    const added = preview(file(page, 'docs/operations-checklist.md'));
    await added.getByRole('heading', { name: 'Record the outcome' }).waitFor();
    assert.equal(await added.locator('[data-gmr-side="old"]').count(), 0);
    assert.equal(await added.locator('pre').count(), 0);
    assert.equal(await added.getByRole('list').count(), 3);
    assert.equal(await added.getByRole('table').count(), 2);
  } finally {
    await page.close();
  }
});

for (const fixture of [
  { origin: hosts[0], renderer: 'Classic Inline', side: 'old', gesture: 'reverse Shift-click', start: 12 },
  { origin: hosts[1], renderer: 'Classic Split', side: 'new', gesture: 'pointer drag', start: 10 },
  { origin: hosts[2], renderer: 'Rapid Inline', side: 'new', gesture: 'reverse Shift-click', start: 12 },
  { origin: hosts[2], renderer: 'Rapid Split', side: 'old', gesture: 'pointer drag', start: 12 },
]) {
  test(`${fixture.renderer} uses a native multiline comment for a ${fixture.gesture} across Markdown blocks`, async () => {
    const page = await openMr(fixture.origin);
    try {
      const guide = reviewGuide(page);
      const rendered = preview(guide);
      if (fixture.renderer === 'Rapid Split') {
        await chooseNativeLayout(page, 'Side-by-side');
        await guide.locator('[data-gmr-preview="split"]').waitFor();
      }
      await rendered.getByRole('heading', { name: 'Deployment review guide' }).first().waitFor();
      const first = numberGutter(guide, fixture.side, String(fixture.start));
      const last = numberGutter(guide, fixture.side, '15');
      if (fixture.gesture === 'pointer drag') await dragLineRange(page, first, last);
      else await clickLineRange(last, first);

      const form = guide.getByRole('textbox', { name: 'Write a comment' });
      await form.waitFor();
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), [
        { side: fixture.side, start: fixture.start, end: 15, file: 'docs/review-guide.md' },
      ]);
      assert.equal(await guide.getByText(`Comment on lines ${fixture.start}–15`).isVisible(), true);
      assert.equal(await guide.locator('[data-native-grid] :is(.line_holder,[data-hunk-lines]):visible').count(), 0,
        'the native composer is visible without duplicating raw lines');
      assert.equal(await rendered.getByText(/^Begin with the/).first().isVisible(), true);

      await form.fill('Check that the recovery owner is available.');
      await view(page).click();
      await rendered.waitFor({ state: 'hidden' });
      assert.equal(await guide.locator('[data-native-grid] :is(.line_holder,[data-hunk-lines]):visible').count() > 0, true);
      assert.equal(await form.inputValue(), 'Check that the recovery owner is available.');

      await view(page).click();
      await form.waitFor();
      assert.equal(await form.inputValue(), 'Check that the recovery owner is available.');
      await clickLineRange(first, last);
      await guide.getByRole('status').filter({ hasText: /A draft is already open on the last line/ }).waitFor();
      assert.equal(await page.evaluate(() => window.nativeRanges.length), 1);
      assert.equal(await form.inputValue(), 'Check that the recovery owner is available.');

      await guide.getByRole('button', { name: 'Cancel' }).click();
      await form.waitFor({ state: 'hidden' });
      assert.equal(await rendered.isVisible(), true);
    } finally {
      await page.close();
    }
  });
}

test('Markdown range selection rejects opposite sides and unloaded hunk gaps', async () => {
  for (const origin of [hosts[1], hosts[2]]) {
    const page = await openMr(origin);
    try {
      const guide = reviewGuide(page);
      const old = numberGutter(guide, 'old', '12');
      const current = numberGutter(guide, 'new', '15');
      await clickLineRange(old, current);
      const warning = guide.getByRole('status').filter({ hasText: /Choose a range on one side within the same loaded GitLab diff section/ });
      await warning.waitFor();
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), []);
      assert.equal(await guide.getByRole('textbox', { name: 'Write a comment' }).count(), 0);

      await clickLineRange(current, numberGutter(guide, 'new', '32'));
      await warning.waitFor();
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), []);
      assert.equal(await guide.getByRole('textbox', { name: 'Write a comment' }).count(), 0);
    } finally {
      await page.close();
    }
  }
});

test('Markdown fills the document column at wide desktop sizes in Unified and Split', async () => {
  for (const [origin, layout, columns] of [[hosts[0], 'unified', 1], [hosts[1], 'split', 2]]) {
    const page = await openMr(origin);
    try {
      await page.setViewportSize({ width: 2200, height: 900 });
      await page.evaluate(() => { document.body.style.maxWidth = 'none'; });
      const card = serviceChecks(page);
      await card.locator(`[data-gmr-preview="${layout}"]`).waitFor();
      const heading = preview(card).getByRole('heading', { name: 'Service checks' });
      assert.equal(await heading.count(), columns);
      const measures = await heading.evaluateAll((headings) => headings.map((element) => {
        const document = element.closest('.gmr-markdown');
        const cell = document.closest('.gmr-cell');
        return {
          width: document.getBoundingClientRect().width,
          rightGap: cell.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(cell).paddingRight)
            - document.getBoundingClientRect().right,
        };
      }));
      assert.ok(measures.every(({ width, rightGap }) => width > 750 && Math.abs(rightGap) < 8),
        `expected the Markdown column to fill available width in ${layout}: ${JSON.stringify(measures)}`);
    } finally {
      await page.close();
    }
  }
});

test('SQL, Go, Python and shell get local syntax colors while markup and images remain inert', async () => {
  const page = await context.newPage();
  const imageRequests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).hostname === 'img.example.test') imageRequests.push(request.url());
  });
  try {
    await navigateMr(page, hosts[0]);
    const rendered = preview(serviceChecks(page));
    await rendered.getByRole('heading', { name: 'Smoke tests' }).waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => {
        const root = document.documentElement;
        root.dataset.fixtureScheme = theme;
        root.classList.toggle('gl-dark', theme === 'dark');
      }, theme);
      for (const language of ['sql', 'go', 'python', 'bash']) {
        const code = rendered.locator(`pre code.hljs.language-${language}`);
        assert.ok(await code.count() > 0, `expected a highlighted ${language} fence`);
        assert.ok(await code.evaluateAll((blocks) => blocks.every((block) => {
          const foreground = getComputedStyle(block).color;
          return Array.from(block.querySelectorAll('[class^="hljs-"]')).some((token) => getComputedStyle(token).color !== foreground);
        })), `expected visible syntax token colors for ${language} in ${theme}`);
      }
    }
    const unknown = rendered.locator('pre code.language-example-unrecognized');
    assert.equal(await unknown.locator('[class^="hljs-"]').count(), 0);
    assert.match(await unknown.textContent(), /<svg onload="window\.gmrFixtureUnsafe = true">/);
    assert.match(await rendered.locator('code.language-bash').allTextContents().then((blocks) => blocks.join('\n')), /<script>window\.gmrFixtureUnsafe = true<\/script>/);
    assert.equal(await rendered.locator('script, svg[onload], img, a[href^="javascript:"]').count(), 0);
    assert.ok(await rendered.locator('input.task-list-item-checkbox').count() > 0);
    assert.equal(await rendered.locator('input.task-list-item-checkbox:not([disabled])').count(), 0);
    assert.equal(await page.evaluate(() => window.gmrFixtureUnsafe), undefined);
    assert.deepEqual(imageRequests, []);
  } finally {
    await page.close();
  }
});

test('nested and ordered items have their own visible gutter and exact old or new native comments', async () => {
  for (const origin of [hosts[0], hosts[1], hosts[2]]) {
    const page = await openMr(origin);
    try {
      const card = serviceChecks(page);
      const rendered = preview(card);
      await rendered.getByRole('heading', { name: 'Checklist' }).first().waitFor();
      assert.equal(await rendered.locator('ol[start="3"] ol li[data-gmr-list-item]').count(), 2);
      assert.equal(await rendered.locator('ul ul li[data-gmr-list-item]').count(), 4);
      for (const side of ['old', 'new']) {
        assert.equal(await numberGutter(card, side, '7').count(), 1);
        assert.equal(await numberGutter(card, side, '8').count(), 1);
        assert.equal(await numberGutter(card, side, '9').count(), 1);
        assert.equal(await numberGutter(card, side, '14').count(), 1);
        assert.equal(await numberGutter(card, side, '16').count(), 1, 'a trailing unmodified blank is not part of the last ordered item');
      }
      const actions = [
        ['old', '8', 'Check the old routing marker.'],
        ['new', '9', 'Attach the updated dashboard.'],
        ['old', '13', 'Record the original service response.'],
        ['new', '15', 'Confirm the paging destination.'],
      ];
      for (const [side, line, text] of actions) {
        const number = numberGutter(card, side, line);
        await number.scrollIntoViewIfNeeded();
        const geometry = await number.evaluate((button) => {
          const gutter = button.closest('[data-gmr-item-gutter]');
          const id = gutter.dataset.gmrItemGutter;
          const item = gutter.closest('.gmr-cell').querySelector(`li[data-gmr-list-item="${CSS.escape(id)}"]`);
          const itemBox = item.getBoundingClientRect();
          const numberBox = button.getBoundingClientRect();
          return { text: item.textContent, deltaY: Math.abs(numberBox.top - itemBox.top), toLeft: numberBox.right < itemBox.left };
        });
        assert.ok(geometry.text.includes(text), `gutter should belong to the item ${text}`);
        assert.ok(geometry.toLeft && geometry.deltaY < 20, `gutter should align with ${side}:${line}`);
        const plus = plusForLine(card, side, line);
        assert.equal(await plus.count(), 1);
        await plus.click();
        const composer = card.getByRole('textbox', { name: 'Write a comment' });
        await composer.waitFor();
        assert.equal(await card.locator('[data-gmr-choices]').count(), 0);
        assert.equal(await card.getByText(`Comment on line ${line}`, { exact: true }).isVisible(), true);
        await card.getByRole('button', { name: 'Cancel' }).click();
        await composer.waitFor({ state: 'hidden' });
      }
      assert.deepEqual(await clickedAnchors(page), actions.map(([side, line]) => ({
        type: 'comment', file: 'docs/service-checks.md', location: `${side}:${line}`,
      })));
      await plusForLine(card, 'new', '10-11').click();
      await card.locator('[data-gmr-line][data-gmr-side="new"]').filter({ hasText: 'Add the new note to the ticket.' }).click();
      const composer = card.getByRole('textbox', { name: 'Write a comment' });
      await composer.waitFor();
      assert.equal((await clickedAnchors(page)).at(-1).location, 'new:11');
      await card.getByRole('button', { name: 'Cancel' }).click();
      await composer.waitFor({ state: 'hidden' });

      const looseList = card.locator('.gmr-cell').filter({ hasText: 'Recheck the safety switch.' });
      const blankComment = looseList.locator('.gmr-gutter:not([data-gmr-item-gutter]) [data-gmr-comment]');
      const itemComment = plusForLine(card, 'new', '52');
      await blankComment.scrollIntoViewIfNeeded();
      const [blankBox, itemBox] = await Promise.all([blankComment.boundingBox(), itemComment.boundingBox()]);
      assert.ok(blankBox && itemBox && (
        blankBox.x + blankBox.width <= itemBox.x || itemBox.x + itemBox.width <= blankBox.x
        || blankBox.y + blankBox.height <= itemBox.y || itemBox.y + itemBox.height <= blankBox.y
      ), 'the residual changed blank does not cover the neighboring item comment action');
      await blankComment.click();
      await composer.waitFor();
      assert.equal((await clickedAnchors(page)).at(-1).location, 'new:53');
    } finally {
      await page.close();
    }
  }
});

test('a range across parent and nested list items reaches GitLab as one native range', async () => {
  for (const origin of [hosts[0], hosts[2]]) {
    const page = await openMr(origin);
    try {
      const card = serviceChecks(page);
      const parent = numberGutter(card, 'new', '7');
      const nested = numberGutter(card, 'new', '9');
      if (origin === hosts[2]) await dragLineRange(page, nested, parent);
      else await clickLineRange(nested, parent);
      await card.getByRole('textbox', { name: 'Write a comment' }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), [
        { side: 'new', start: 7, end: 9, file: 'docs/service-checks.md' },
      ]);
      assert.equal(await card.getByText('Comment on lines 7–9', { exact: true }).isVisible(), true);
      assert.equal(await card.locator('[data-native-grid] :is(.line_holder,[data-hunk-lines]):visible').count(), 0);
    } finally {
      await page.close();
    }
  }
});

test('Classic and Rapid Compare changes keep the native checkbox synchronized across reopen and remount', async () => {
  for (const origin of [hosts[0], hosts[2]]) {
    const page = await openMr(origin);
    try {
      await waitForView(page, true);
      const settings = compareToggle(page);
      const panel = comparePanel(page);
      const checkbox = markdownCheckbox(page);
      const whitespace = panel.getByRole('checkbox', { name: 'Show whitespace changes' });
      const oneFile = panel.getByRole('checkbox', { name: 'Show one file at a time' });

      await settings.focus();
      await page.keyboard.press('Enter');
      await checkbox.waitFor();
      assert.equal(await panel.getByText('Compare changes', { exact: true }).isVisible(), true);
      assert.equal(await checkbox.isChecked(), true);
      assert.equal(await checkbox.getAttribute('aria-keyshortcuts'), 'Control+Shift+M');
      assert.deepEqual(await checkbox.evaluate((input) => {
        const row = input.closest('[data-gmr-view-setting]');
        return { preceding: row.previousElementSibling.dataset.testid, inListbox: Boolean(row.closest('[role="listbox"]')) };
      }), { preceding: 'file-by-file', inListbox: false });

      await page.keyboard.press('ArrowUp');
      const splitOption = panel.getByRole('option', { name: 'Side-by-side' });
      assert.equal(await splitOption.evaluate((element) => document.activeElement === element), true);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Tab');
      assert.equal(await whitespace.evaluate((element) => document.activeElement === element), true);
      await page.keyboard.press('Tab');
      assert.equal(await oneFile.evaluate((element) => document.activeElement === element), true);
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      assert.equal(await checkbox.evaluate((element) => document.activeElement === element), true);
      await page.keyboard.press('Space');
      await waitForView(page, false);
      assert.equal(await checkbox.isChecked(), false);
      assert.equal(await checkbox.evaluate((element) => document.activeElement === element), true);
      assert.equal(await oneFile.isChecked(), true);
      assert.equal(await whitespace.isChecked(), true);
      assert.deepEqual(await page.evaluate(() => window.nativeViewSettings), [{ id: 'fixture-file-by-file', checked: true }]);

      await page.keyboard.press('Control+Shift+M');
      await waitForView(page, true);
      assert.equal(await checkbox.isChecked(), true);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      assert.equal(await settings.evaluate((element) => document.activeElement === element), true);

      await view(page).click();
      await waitForView(page, false);
      await settings.click();
      await checkbox.waitFor();
      assert.equal(await checkbox.isChecked(), false);
      const previousPanelId = await panel.getAttribute('id');
      await page.evaluate(() => window.remountCompareSettings());
      await checkbox.waitFor();
      assert.notEqual(await panel.getAttribute('id'), previousPanelId);
      assert.equal(await panel.locator('[data-gmr-view-setting]').count(), 1);
      assert.equal(await checkbox.isChecked(), false);
      assert.equal(await oneFile.isChecked(), true);

      await checkbox.check();
      await waitForView(page, true);
      assert.equal(await checkbox.isChecked(), true);
      assert.deepEqual(await page.evaluate(() => window.nativeViewSettings), [{ id: 'fixture-file-by-file', checked: true }]);

      await oneFile.evaluate((input) => input.closest('[data-testid="file-by-file"]').remove());
      await panel.locator('[data-testid="show-whitespace"] + [data-gmr-view-setting]').waitFor();
      assert.equal(await panel.locator('[data-gmr-view-setting]').count(), 1);
      assert.equal(await checkbox.isChecked(), true);
    } finally {
      await page.close();
    }
  }
});

test('physical Ctrl+Shift+M and the Chrome command bridge toggle once without stealing editable input', async () => {
  const page = await openMr(hosts[0], '', 'MacIntel');
  try {
    await waitForView(page, true);
    const initialWrites = await modeWrites(page);
    assert.equal(await view(page).getAttribute('aria-keyshortcuts'), 'Control+Shift+M');

    await page.keyboard.press('Meta+Shift+M');
    await page.keyboard.press('Alt+Shift+M');
    assert.equal(await modeWrites(page), initialWrites);

    await page.keyboard.press('Control+Shift+M');
    await waitForView(page, false);
    assert.equal(await modeWrites(page), initialWrites + 1);
    await toggleFromCommandBridge(page);
    await waitForView(page, true);
    assert.equal(await modeWrites(page), initialWrites + 2);

    await page.keyboard.down('Control');
    await page.keyboard.down('Shift');
    await page.keyboard.down('m');
    await page.keyboard.down('m');
    await page.keyboard.up('m');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Control');
    await waitForView(page, false);
    assert.equal(await modeWrites(page), initialWrites + 3);
    await view(page).click();
    await waitForView(page, true);

    await chooseChangedLine(page, 0, 'Second old sentence');
    const editor = handbook(page).getByRole('textbox', { name: 'Write a comment' });
    await editor.fill('Keep this comment draft.');
    await editor.focus();
    const editingWrites = await modeWrites(page);
    await page.keyboard.press('Control+Shift+M');
    await toggleFromCommandBridge(page);
    assert.equal(await modeWrites(page), editingWrites);
    assert.equal(await editor.inputValue(), 'Keep this comment draft.');
    assert.equal(await view(page).getAttribute('aria-pressed'), 'true');

    await page.evaluate(() => {
      const editor = document.createElement('div');
      editor.contentEditable = 'true';
      editor.textContent = 'A rich editor draft';
      document.body.append(editor);
      editor.focus();
    });
    await page.keyboard.press('Control+Shift+M');
    await toggleFromCommandBridge(page);
    assert.equal(await modeWrites(page), editingWrites);

    await page.evaluate(() => {
      document.activeElement.blur();
      history.pushState(null, '', location.pathname.replace(/\/diffs$/, ''));
      document.addEventListener('keydown', (event) => {
        if (event.code === 'KeyM') window.fixtureUnclaimedShortcut = !event.defaultPrevented;
      });
    });
    await view(page).waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+Shift+M');
    assert.equal(await page.evaluate(() => window.fixtureUnclaimedShortcut), true);
    assert.equal(await modeWrites(page), editingWrites);
  } finally {
    await page.close();
  }
});
