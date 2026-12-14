import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deepLink, hosts, mediaHost, mrPath, registerFixtureRoutes, repositoryAssetPath, uploadedChartPath } from './browser-fixture.mjs';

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

function listingGuide(page) {
  return file(page, 'docs/listing-guide.md');
}

function sourceRowsGuide(page) {
  return file(page, 'docs/source-rows-guide.md');
}

function mediaGuide(page) {
  return file(page, 'docs/media-guide.md');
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

async function clickComment(control) {
  await control.locator('xpath=../..').hover();
  await control.click();
}

async function commentAffordance(control) {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return { opacity: Number(style.opacity), pointerEvents: style.pointerEvents };
  });
}

async function changeMarker(content) {
  return content.evaluate((element) => getComputedStyle(element, '::before').content);
}

async function selectedText(content) {
  return content.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const result = selection.toString();
    selection.removeAllRanges();
    return result.replace(/\n$/, '');
  });
}

async function waitForImage(page, image, width, height, lazySlot) {
  let decoded;
  if (lazySlot) {
    // A Rapid Diffs card can move as its virtualized neighbors are painted.
    decoded = await page.waitForFunction(({ slot, width, height }) => {
      const img = slot.querySelector('img');
      const rect = slot.getBoundingClientRect();
      if (img?.complete && img.clientWidth > 0 && img.naturalWidth === width && img.naturalHeight === height) {
        return { src: img.src, alt: img.alt, width: img.clientWidth, column: img.closest('.gmr-markdown').clientWidth };
      }
      if (!rect.height || rect.top < 0 || rect.bottom > innerHeight) slot.scrollIntoView({ block: 'center', behavior: 'instant' });
      return false;
    }, { slot: await lazySlot.elementHandle(), width, height });
  } else {
    decoded = await page.waitForFunction(({ img, width, height }) => img.complete && img.naturalWidth === width && img.naturalHeight === height && { src: img.src },
      { img: await image.elementHandle(), width, height });
  }
  const state = await decoded.jsonValue();
  assert.match(state.src, /^blob:/);
  return state;
}

function mediaSlot(rendered, kind, label) {
  return rendered.locator(`[data-gmr-media-slot="${kind}"]`).filter({ hasText: label });
}

async function verifyPlayer(page, player) {
  await player.waitFor();
  const element = await player.elementHandle();
  await page.waitForFunction((node) => node.readyState > 0 && Number.isFinite(node.duration) && node.duration > 0, element);
  assert.deepEqual(await player.evaluate((node) => ({ controls: node.controls, autoplay: node.autoplay, paused: node.paused })),
    { controls: true, autoplay: false, paused: true });
  assert.equal(await player.evaluate((node) => Boolean(node.closest('a'))), false);
  assert.match(await player.getAttribute('src'), /^blob:/);
  await player.evaluate(async (node) => {
    node.muted = true;
    await node.play();
  });
  await page.waitForFunction((node) => node.currentTime > 0, element);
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

async function commentOnSecondSentence(page, side) {
  await clickComment(plusForLine(handbook(page), side, '4'));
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

async function dragThroughGutter(page, start, last) {
  const firstGutter = start.locator('xpath=ancestor::div[contains(concat(" ",normalize-space(@class)," ")," gmr-gutter ")][1]');
  const lastGutter = last.locator('xpath=..');
  await view(page).focus();
  await lastGutter.scrollIntoViewIfNeeded();
  await firstGutter.hover();
  const [begin, end] = await Promise.all([start.boundingBox(), lastGutter.boundingBox()]);
  assert.ok(begin && end, 'both gutters fit in the viewport');
  const release = { x: end.x + end.width / 2, y: end.y + end.height / 2 };
  assert.equal(await last.evaluate((handle, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit?.closest('.gmr-gutter') === handle.parentElement && !hit.closest('[data-gmr-range]');
  }, release), true, 'the pointer releases in the destination gutter outside the number button');

  await page.mouse.move(begin.x + begin.width / 2, begin.y + begin.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(end.x + end.width + 28, (begin.y + release.y) / 2, { steps: 6 });
    await page.mouse.move(release.x, release.y, { steps: 6 });
    return await lastGutter.evaluate((gutter) => gutter.classList.contains('gmr-range-selected'));
  } finally {
    await page.mouse.up();
  }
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
    const paragraphs = await expandedMd.locator('p').filter({ hasText: /First (?:old|new) sentence/ }).allTextContents();
    assert.deepEqual(paragraphs.map((text) => text.replace(/\s+/g, ' ').trim()), [
      'First old sentence Second old sentence',
      'First new sentence Second new sentence',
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
    await commentOnSecondSentence(page, 'old');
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

    await commentOnSecondSentence(page, 'new');
    assert.deepEqual((await clickedAnchors(page)).filter(({ type }) => type === 'comment'), [
      { type: 'comment', file: 'docs/handbook.md', location: 'old:4' },
      { type: 'comment', file: 'docs/handbook.md', location: 'new:4' },
    ]);
    const secondDraft = card.locator('[data-testid="notes-holder"] .discussion-form-container').nth(1);
    await preview(card).waitFor({ state: 'hidden' });
    await draft.waitFor();
    const secondEditor = secondDraft.getByRole('textbox', { name: 'Write a comment' });
    await secondEditor.fill('Keep this draft on its native Preview tab');
    await secondEditor.evaluate((editor) => {
      // GitLab's native Preview tab hides Write without unmounting the composer.
      const write = document.createElement('div');
      write.className = 'md-write-holder';
      write.style.display = 'none';
      const preview = document.createElement('div');
      preview.className = 'md-preview-holder';
      preview.textContent = editor.value;
      editor.replaceWith(write, preview);
      write.append(editor);
    });
    await view(page).click();
    await waitForView(page, false);
    await view(page).click();
    await preview(sourceRowsGuide(page)).waitFor();
    assert.equal(await preview(card).isVisible(), false);
    assert.equal(await secondDraft.locator('.md-preview-holder').isVisible(), true);
    assert.equal(await secondDraft.locator('textarea').inputValue(), 'Keep this draft on its native Preview tab');
    await secondDraft.getByRole('button', { name: 'Cancel' }).click();
    await preview(card).waitFor();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), 'Draft survives switching to Raw');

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

for (const [origin, renderer] of [[hosts[1], 'Classic Split'], [hosts[2], 'Rapid Inline']]) {
  test(`${renderer} keeps only the file with multiple native drafts in Raw until one draft is closed`, async () => {
    const page = await openMr(origin);
    try {
      const card = sourceRowsGuide(page);
      const independent = handbook(page);
      const withoutDrafts = listingGuide(page);
      const draftAt = (fileCard, line) => fileCard.locator('.discussion-form-container, [data-discussion-row] form')
        .filter({ has: page.getByText(`Comment on line ${line}`, { exact: true }) });
      const editorOf = (draft) => draft.getByRole('textbox', { name: 'Write a comment' });
      const drafts = [
        { fileCard: card, line: 7, text: 'Record the old health checks.' },
        { fileCard: card, line: 8, text: 'Confirm the canary start time.' },
        { fileCard: independent, line: 4, text: 'Keep the handbook draft open.' },
      ];

      await preview(card).getByRole('table').first().waitFor();
      await view(page).click();
      await waitForView(page, false);
      for (const { fileCard, line, text } of drafts) {
        if (origin === hosts[2]) {
          await fileCard.locator(`td.rd-line-number[data-position="new"][data-change="added"] a[data-line-number="${line}"]`).hover();
          await fileCard.locator('[data-new-discussion-toggle]').click();
        } else {
          await fileCard.locator(`[data-fixture-line="${line}"][data-fixture-side="new"]`)
            .getByRole('button', { name: 'Add a comment to this line' }).click();
        }
        await editorOf(draftAt(fileCard, line)).fill(text);
      }
      const nativeThread = origin === hosts[2]
        ? independent.getByTestId('gutter-avatar')
        : independent.locator('[data-native-thread="8"] img');
      await nativeThread.click();
      const discussion = independent.locator('[data-testid="notes-holder"], [data-discussion-row]')
        .filter({ hasText: 'Existing GitLab comment' });
      await discussion.evaluate((holder) => {
        const cell = holder.lastElementChild;
        if (holder.children.length === 1 && holder.matches('.diff-grid-comments')) {
          holder.prepend(document.createElement('div'));
        }
        const reply = document.createElement('div');
        reply.dataset.testid = 'reply-wrapper';
        const openReply = document.createElement('textarea');
        openReply.setAttribute('aria-label', 'Empty reply');
        reply.append(openReply);
        const readOnly = document.createElement('textarea');
        readOnly.setAttribute('aria-label', 'Read-only comment preview');
        readOnly.readOnly = true;
        readOnly.value = 'Existing comment';
        cell.append(reply, readOnly);
      });
      await discussion.getByRole('textbox', { name: 'Empty reply' }).waitFor();
      await discussion.getByRole('textbox', { name: 'Read-only comment preview' }).waitFor();

      await view(page).click();
      await waitForView(page, true);
      await preview(withoutDrafts).waitFor();
      assert.equal(await preview(card).isVisible(), false, 'the file with two native drafts stays in Raw');
      assert.equal(await card.locator('[data-native-grid] :is(.line_holder,[data-hunk-lines])').first().isVisible(), true);
      for (const { fileCard, line, text } of drafts) {
        const editor = editorOf(draftAt(fileCard, line));
        await editor.waitFor();
        assert.equal(await editor.inputValue(), text);
      }

      const closed = draftAt(card, 7);
      await closed.getByRole('button', { name: 'Cancel' }).click();
      await closed.waitFor({ state: 'detached' });
      await preview(card).waitFor();
      assert.equal(await card.locator('[data-native-grid] :is(.line_holder,[data-hunk-lines]):visible').count(), 0);
      for (const { fileCard, line, text } of drafts.slice(1)) {
        const editor = editorOf(draftAt(fileCard, line));
        await editor.waitFor();
        assert.equal(await editor.inputValue(), text);
      }
    } finally {
      await page.close();
    }
  });
}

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
    await commentOnSecondSentence(page, 'new');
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
    await commentOnSecondSentence(page, 'new');
    await card.getByRole('textbox', { name: 'Write a comment' }).waitFor();
    assert.deepEqual(await clickedAnchors(page), [{ type: 'comment', file: 'docs/handbook.md', location: 'new:4' }]);

    await card.locator('[data-gmr-thread]').first().click();
    await card.getByText('Existing GitLab comment').waitFor();

    await chooseNativeLayout(page, 'Side-by-side');
    await card.locator('[data-gmr-preview="split"]').getByText(/First old sentence/).waitFor();
    await commentOnSecondSentence(page, 'old');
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
    await commentOnSecondSentence(page, 'new');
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
    assert.ok(await blanks.evaluateAll((cells) => cells.every((cell) => cell.getBoundingClientRect().height > 0)), 'blank lines retain their own visible row');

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

test('repository images use exact old and new refs, resize their list gutter, and preserve the native comment line', async () => {
  for (const origin of [hosts[0], hosts[3]]) {
    const page = await context.newPage();
    const synthetic = origin === hosts[3];
    const beforeUrl = origin + repositoryAssetPath('chart.png', 'old', synthetic);
    const afterUrl = origin + repositoryAssetPath('chart.png', 'new', synthetic);
    const requests = [];
    let releaseImage;
    const delayedImage = new Promise((resolve) => { releaseImage = resolve; });
    page.on('request', (request) => {
      if (request.url().endsWith('/chart.png')) requests.push(request.url());
    });
    await page.route(afterUrl, async (route) => {
      await delayedImage;
      await route.fallback();
    });
    try {
      await navigateMr(page, origin);
      const card = mediaGuide(page);
      const rendered = preview(card);
      const marker = numberGutter(card, 'new', '4');
      const baselineSlot = mediaSlot(rendered, 'image', 'Baseline chart');
      const candidateSlot = mediaSlot(rendered, 'image', 'Candidate chart');
      const baselineImage = await waitForImage(page, rendered.getByRole('img', { name: 'Baseline chart', exact: true }), 96, 48, baselineSlot);
      assert.equal(baselineImage.alt, 'Baseline chart');
      await marker.scrollIntoViewIfNeeded();
      const markerOffset = (number) => {
        const gutter = number.closest('[data-gmr-item-gutter]');
        const top = gutter.closest('.gmr-cell').getBoundingClientRect().top;
        return gutter.getBoundingClientRect().top - top;
      };
      const beforeLoad = await marker.evaluate(markerOffset);
      releaseImage();
      const image = rendered.getByRole('img', { name: 'Candidate chart', exact: true });
      const candidateImage = await waitForImage(page, image, 180, 120, candidateSlot);
      assert.equal(candidateImage.alt, 'Candidate chart');
      const markerElement = await marker.elementHandle();
      await page.waitForFunction(({ number, initial }) => {
        const gutter = number.closest('[data-gmr-item-gutter]');
        const block = gutter.closest('.gmr-cell');
        const item = block.querySelector(`li[data-gmr-list-item="${CSS.escape(gutter.dataset.gmrItemGutter)}"]`);
        const offset = gutter.getBoundingClientRect().top - block.getBoundingClientRect().top;
        return offset > initial + 30 && Math.abs(gutter.getBoundingClientRect().top - item.getBoundingClientRect().top) < 8;
      }, { number: markerElement, initial: beforeLoad });
      assert.deepEqual(new Set(requests.filter((url) => url.includes('/-/raw/'))), new Set([beforeUrl, afterUrl]));

      const afterLoad = await marker.evaluate(markerOffset);
      await view(page).scrollIntoViewIfNeeded();
      await image.waitFor({ state: 'detached' });
      assert.ok(Math.abs((await marker.evaluate(markerOffset)) - afterLoad) < 2, 'the offscreen image reserves its layout');
      assert.notEqual((await waitForImage(page, image, 180, 120, candidateSlot)).src, candidateImage.src);

      await page.setViewportSize({ width: 320, height: 900 });
      const narrowImage = await waitForImage(page, image, 180, 120, candidateSlot);
      assert.ok(narrowImage.width > 0 && narrowImage.width < 180 && narrowImage.width <= narrowImage.column);
      await page.setViewportSize({ width: 1280, height: 800 });
      await clickComment(plusForLine(card, 'new', '4'));
      await card.getByRole('textbox', { name: 'Write a comment' }).waitFor();
      assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: 'docs/media-guide.md', location: 'new:4' });
      await card.getByRole('button', { name: 'Cancel' }).click();

      if (!synthetic) {
        await numberGutter(card, 'new', '26').scrollIntoViewIfNeeded();
        await waitForImage(page, rendered.getByRole('img', { name: 'Baseline attachment', exact: true }), 96, 48,
          mediaSlot(rendered, 'image', 'Baseline attachment'));
        await waitForImage(page, rendered.getByRole('img', { name: 'Candidate attachment', exact: true }), 180, 120,
          mediaSlot(rendered, 'image', 'Candidate attachment'));
        assert.ok(requests.includes(origin + uploadedChartPath('old')) && requests.includes(origin + uploadedChartPath('new')));
      }
    } finally {
      releaseImage();
      await page.close();
    }
  }
});

test('Markdown audio, video, and remote images request assets only when explicitly loaded and decode real bytes', async () => {
  const page = await context.newPage();
  const origin = hosts[0];
  const requests = [];
  const headers = new Map();
  page.on('request', (request) => {
    if (request.url().startsWith(mediaHost) || /\.(wav|webm)$/.test(request.url())) {
      requests.push(request.url());
      headers.set(request.url(), request.allHeaders());
    }
  });
  try {
    await navigateMr(page, origin);
    const rendered = preview(mediaGuide(page));
    await rendered.getByRole('heading', { name: 'Walkthrough', exact: true }).waitFor();
    assert.equal(await rendered.locator('audio, video').count(), 0);
    assert.equal(await rendered.getByRole('img', { name: 'Remote chart', exact: true }).count(), 0);
    assert.deepEqual(requests, []);

    const assets = [
      { kind: 'video', label: 'Candidate video', url: origin + repositoryAssetPath('walkthrough.webm', 'new') },
      { kind: 'audio', label: 'Candidate audio', url: origin + repositoryAssetPath('alert.wav', 'new') },
      { kind: 'video', label: 'Linked clip', url: origin + repositoryAssetPath('linked.webm', 'new') },
      { kind: 'video', label: 'Remote walkthrough', url: `${mediaHost}/walkthrough.webm` },
      { kind: 'audio', label: 'Remote alert', url: `${mediaHost}/alert.wav` },
    ];
    const allowed = [];
    for (const { kind, label, url } of assets) {
      const slot = mediaSlot(rendered, kind, label);
      await slot.locator('[data-gmr-load-media]').click();
      await verifyPlayer(page, slot.locator(kind));
      allowed.push(url);
      assert.deepEqual(new Set(requests), new Set(allowed));
      assert.equal((await headers.get(url)).referer, undefined);
    }
    await mediaSlot(rendered, 'image', 'Remote chart').locator('[data-gmr-load-media]').click();
    await waitForImage(page, rendered.getByRole('img', { name: 'Remote chart', exact: true }), 180, 120);
    assert.deepEqual(new Set(requests), new Set([...allowed, `${mediaHost}/chart.png`]));
    assert.equal(await rendered.getByRole('link', { name: 'Open the reference' }).getAttribute('href'), `${mediaHost}/report.html`);
    assert.equal(await rendered.getByRole('link', { name: 'Linked clip', exact: true }).getAttribute('href'), `${mediaHost}/linked-reference.html`);

    const loadedRequests = [...requests];
    await view(page).click();
    await waitForView(page, false);
    await view(page).click();
    await waitForView(page, true);
    await mediaSlot(rendered, 'video', 'Remote walkthrough').locator('[data-gmr-load-media]').waitFor();
    assert.equal(await rendered.locator('audio, video').count(), 0);
    assert.equal(await rendered.getByRole('img', { name: 'Remote chart', exact: true }).count(), 0);
    assert.deepEqual(requests, loadedRequests);
  } finally {
    await page.close();
  }
});

test('media errors preserve usable captions and cannot turn raw HTML or redirects into embeds', async () => {
  const page = await context.newPage();
  const remoteRequests = [];
  page.on('request', (request) => {
    if (request.url().startsWith(mediaHost)) remoteRequests.push(request.url());
  });
  try {
    await navigateMr(page, hosts[0]);
    const rendered = preview(mediaGuide(page));
    for (const label of ['Unavailable chart', 'HTML decoy', 'Broken image']) {
      const slot = mediaSlot(rendered, 'image', label);
      await slot.scrollIntoViewIfNeeded();
      await slot.getByRole('link', { name: 'Open original' }).waitFor();
      assert.match(await slot.locator('[data-gmr-media-status]').textContent(), /could not load/i);
      assert.equal(await slot.locator('img').count(), 0);
    }

    assert.deepEqual(remoteRequests, []);
    const redirect = mediaSlot(rendered, 'image', 'Redirect decoy');
    await redirect.locator('[data-gmr-load-media]').click();
    await redirect.getByRole('link', { name: 'Open original' }).waitFor();
    assert.match(await redirect.locator('[data-gmr-media-status]').textContent(), /could not load/i);
    assert.equal(await redirect.locator('img').count(), 0);
    assert.deepEqual(remoteRequests, [`${mediaHost}/redirect.png`]);

    assert.equal(await rendered.locator('script, iframe, embed, video, [onerror]').count(), 0);
    assert.match(await rendered.textContent(), /<video src="https:\/\/media\.example\.test\/raw-html\.webm"/);
    assert.equal(await page.evaluate(() => window.gmrFixtureUnsafe), undefined);
  } finally {
    await page.close();
  }
});

test('Markdown prose keeps normal text selection and a gutter drag cannot cross Split sides', async () => {
  const page = await openMr(hosts[1]);
  try {
    const guide = reviewGuide(page);
    const paragraph = preview(guide).getByText(/^Begin with the canary environment/);
    await paragraph.scrollIntoViewIfNeeded();
    const textBox = await paragraph.evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode();
      let last = first;
      let remaining = 36;
      while (remaining > last.length) {
        remaining -= last.length;
        last = walker.nextNode();
      }
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(last, remaining);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2, width: rect.width };
    });
    await page.mouse.move(textBox.x + 1, textBox.y);
    await page.mouse.down();
    await page.mouse.move(textBox.x + textBox.width - 1, textBox.y, { steps: 8 });
    await page.mouse.up();
    assert.match(await page.evaluate(() => String(window.getSelection())), /canary environment/);
    assert.deepEqual(await clickedAnchors(page), []);

    const painted = await dragThroughGutter(page, numberGutter(guide, 'new', '12'), numberGutter(guide, 'old', '15'));
    assert.equal(painted, false);
    assert.deepEqual(await clickedAnchors(page), []);
    assert.deepEqual(await page.evaluate(() => window.nativeRanges), []);
    assert.equal(await guide.getByRole('textbox', { name: 'Write a comment' }).count(), 0);

    const plus = plusForLine(guide, 'new', '12');
    await plus.locator('xpath=../..').hover();
    const box = await plus.boundingBox();
    assert.ok(box);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 36, y + 22, { steps: 4 });
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await clickedAnchors(page), [], 'returning to the original + after dragging is not a click');
    assert.deepEqual(await page.evaluate(() => window.nativeRanges), []);
  } finally {
    await page.close();
  }
});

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

      await clickLineRange(numberGutter(guide, 'new', '22'), numberGutter(guide, 'new', '32'));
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

test('highlighted SQL and nested Go listings number body lines and preserve clean multiline selection', async () => {
  const page = await openMr(hosts[0]);
  try {
    const card = listingGuide(page);
    const rendered = preview(card);
    const sql = rendered.locator('pre[data-gmr-code-listing]').filter({ hasText: 'sum(failed)' });
    await sql.waitFor();
    const lines = sql.locator('[data-gmr-code-line]');
    const body = [
      'SELECT region, sum(failed)', 'FROM deployment_jobs', '', "WHERE status = 'ready'",
      'GROUP BY region, zone, service, deployment_owner, change_window_identifier, current_release_channel;',
    ];
    assert.deepEqual(await lines.allTextContents(), body);
    assert.ok(await lines.first().locator('.hljs-keyword').count() > 0);
    assert.equal(await numberGutter(card, 'new', '8').textContent(), '8');
    assert.equal(await numberGutter(card, 'new', '7').count(), 1);
    assert.equal(await plusForLine(card, 'new', '7').count(), 0, 'unchanged listing body lines retain numbers only');
    assert.equal(await plusForLine(card, 'new', '8').count(), 1, 'a changed blank body line remains commentable');
    assert.deepEqual(await lines.evaluateAll((elements) => elements.map((line) => Number(line.dataset.gmrCodeSourceLine))), [6, 7, 8, 9, 10]);
    const blankLine = sql.locator('[data-gmr-code-source-line="8"]');
    const [blankBox, blankGutter] = await Promise.all([blankLine.boundingBox(), numberGutter(card, 'new', '8').locator('xpath=..').boundingBox()]);
    assert.ok(blankBox && blankGutter && blankBox.height > 0 && Math.abs(blankBox.y - blankGutter.y) < 10);
    const adjacentCode = await sql.locator('[data-gmr-code-source-line="7"]').boundingBox();
    assert.ok(adjacentCode && Math.abs(blankBox.height - adjacentCode.height) < 1, 'blank code lines keep the listing’s line geometry');
    await sql.locator('[data-gmr-code-source-line="9"]').hover();
    assert.equal((await commentAffordance(plusForLine(card, 'new', '9'))).opacity, 1);
    assert.equal((await commentAffordance(plusForLine(card, 'new', '8'))).opacity, 0);

    const code = sql.locator('code');
    const plainSql = body.join('\n');
    assert.equal(await code.textContent(), plainSql + '\n');
    assert.equal(await selectedText(code), plainSql);

    const go = rendered.locator('li pre[data-gmr-code-listing] code.language-golang');
    await go.waitFor();
    assert.equal(await go.locator('[data-gmr-code-line]').count(), 5);
    assert.equal(await go.locator('[data-gmr-code-line]').nth(1).textContent(), '');
    assert.ok(await go.locator('.hljs-keyword').count() > 0);
    assert.equal(await numberGutter(card, 'new', '19').count(), 1);

    const quoted = rendered.locator('blockquote pre[data-gmr-code-listing]').filter({ hasText: 'candidate' });
    const quotedLines = quoted.locator('[data-gmr-code-line]');
    assert.equal(await quotedLines.count(), 3);
    assert.equal(await quotedLines.nth(1).textContent(), '  verification status */ state');
    assert.equal(await quotedLines.nth(0).locator('.hljs-comment').count(), 1);
    assert.equal(await quotedLines.nth(1).locator('.hljs-comment').count(), 1);
    assert.equal(await selectedText(quoted.locator('code')), 'SELECT /* candidate\n  verification status */ state\nFROM rollouts;');

    const directFence = rendered.locator('li pre[data-gmr-code-listing]').filter({ hasText: 'current_timestamp' });
    await directFence.waitFor();
    const gutter = numberGutter(card, 'new', '32').locator('xpath=..');
    assert.equal(await gutter.getAttribute('data-gmr-code-gutter'), '32');
    assert.equal(await gutter.evaluate((element) => {
      const current = element.getBoundingClientRect();
      const cell = element.closest('.gmr-cell');
      return [...cell.querySelectorAll('[data-gmr-item-gutter]')].every((item) => {
        const other = item.getBoundingClientRect();
        return !other.height || current.bottom <= other.top || other.bottom <= current.top
          || current.right <= other.left || other.right <= current.left;
      });
    }), true, 'the list-item gutter does not cover the first listing line');

    for (const fenceLine of [5, 11, 15, 21, 23, 27, 31, 33]) {
      assert.equal(await rendered.locator(`[data-gmr-code-gutter="${fenceLine}"]`).count(), 0,
        `fence delimiter line ${fenceLine} is not a displayed code body row`);
    }

    await page.setViewportSize({ width: 420, height: 900 });
    const longLineNumber = numberGutter(card, 'new', '10');
    const left = await longLineNumber.evaluate((number) => number.getBoundingClientRect().left);
    const scrollLeft = await sql.evaluate((pre) => {
      for (const candidate of [pre, pre.closest('.gmr-markdown')]) {
        candidate.scrollLeft = 36;
        if (candidate.scrollLeft) return candidate.scrollLeft;
      }
      return 0;
    });
    assert.ok(scrollLeft > 0);
    assert.equal(await longLineNumber.evaluate((number) => number.getBoundingClientRect().left), left);
  } finally {
    await page.close();
  }
});

test('listing line plus and held ranges keep exact old/new native positions, with delimiters in Raw', async () => {
  for (const origin of [hosts[1], hosts[2]]) {
    const page = await openMr(origin);
    try {
      const rapid = origin === hosts[2];
      const card = listingGuide(page);
      if (rapid) await chooseNativeLayout(page, 'Side-by-side');
      await card.locator('[data-gmr-preview="split"]').waitFor();
      const editor = card.getByRole('textbox', { name: 'Write a comment' });
      for (const [side, line] of [['old', 6], ['new', 8], ['new', 19], ['old', 25]]) {
        await clickComment(plusForLine(card, side, String(line)));
        await editor.waitFor();
        assert.equal(await card.locator('[data-gmr-choices]').count(), 0);
        assert.deepEqual((await clickedAnchors(page)).at(-1), {
          type: 'comment', file: 'docs/listing-guide.md', location: `${side}:${line}`,
        });
        await card.getByRole('button', { name: 'Cancel' }).click();
        await editor.waitFor({ state: 'hidden' });
      }

      const side = rapid ? 'old' : 'new';
      const start = rapid ? numberGutter(card, side, '9') : plusForLine(card, side, '6');
      const end = numberGutter(card, side, rapid ? '6' : '9');
      assert.equal(await dragThroughGutter(page, start, end), true);
      await editor.waitFor();
      assert.equal(await card.getByText('Comment on lines 6–9', { exact: true }).isVisible(), true);
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), [
        { side, start: 6, end: 9, file: 'docs/listing-guide.md' },
      ]);
      assert.deepEqual(await card.locator('[data-gmr-code-source-line].gmr-code-range-selected').evaluateAll((lines) =>
        lines.map((line) => Number(line.dataset.gmrCodeSourceLine))), [6, 7, 8, 9]);
      assert.equal(await card.locator('[data-native-grid] :is(.line_holder,[data-hunk-lines]):visible').count(), 0);
      await card.getByRole('button', { name: 'Cancel' }).click();
      await editor.waitFor({ state: 'hidden' });

      await view(page).click();
      await waitForView(page, false);
      if (rapid) {
        const number = card.locator('td.rd-line-number[data-position="new"][data-change="added"] a[data-line-number="15"]');
        const rawRow = number.locator('xpath=../..');
        assert.equal(await rawRow.locator('.rd-line-content[data-change="added"]').textContent(), '  ```golang');
        await number.hover();
        await card.locator('[data-new-discussion-toggle]').click();
      } else {
        const rawSide = card.locator('[data-fixture-line="15"][data-fixture-side="new"]');
        assert.equal(await rawSide.locator('.line_content').textContent(), '  ```golang');
        await rawSide.getByRole('button', { name: 'Add a comment to this line' }).click();
      }
      await editor.waitFor();
      assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: 'docs/listing-guide.md', location: 'new:15' });
      await card.getByRole('button', { name: 'Cancel' }).click();
      await view(page).click();
      await waitForView(page, true);
    } finally {
      await page.close();
    }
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
        await clickComment(plus);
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
      await clickComment(plusForLine(card, 'new', '11'));
      const composer = card.getByRole('textbox', { name: 'Write a comment' });
      await composer.waitFor();
      assert.equal((await clickedAnchors(page)).at(-1).location, 'new:11');
      await card.getByRole('button', { name: 'Cancel' }).click();
      await composer.waitFor({ state: 'hidden' });

      const blankComment = plusForLine(card, 'new', '53');
      const itemComment = plusForLine(card, 'new', '52');
      await blankComment.scrollIntoViewIfNeeded();
      const [blankBox, itemBox, nextItemBox] = await Promise.all([
        blankComment.boundingBox(), itemComment.boundingBox(), numberGutter(card, 'new', '54').boundingBox(),
      ]);
      assert.ok(blankBox && itemBox && nextItemBox && itemBox.y + itemBox.height <= blankBox.y && blankBox.y < nextItemBox.y,
        'the residual changed blank has its own gutter between the surrounding list items');
      await clickComment(blankComment);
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

test('ordered list gutters leave only the exact changed separator after the items', async () => {
  const path = 'docs/checklist-spacing.md';
  for (const origin of [hosts[1], hosts[2]]) {
    const page = await openMr(origin);
    try {
      const card = file(page, path);
      const cells = preview(card).locator('.gmr-cell');
      const candidate = cells.filter({ hasText: 'Open the change ticket.' }).getByRole('list');
      await candidate.waitFor();
      assert.equal(await candidate.getByRole('listitem').count(), 4);
      for (const side of ['old', 'new']) {
        const cell = cells.filter({ hasText: side === 'old' ? 'Open the release ticket.' : 'Open the change ticket.' });
        const listGutters = cell.locator(`[data-gmr-range][data-gmr-side="${side}"]:visible`);
        assert.deepEqual(await listGutters.evaluateAll((controls) => controls.map((control) => control.dataset.gmrRange)),
          ['28', '29', '30', '31', '32']);
        const separator = numberGutter(card, side, '32');
        assert.equal(await separator.textContent(), '32');
        assert.equal(await separator.getAttribute('aria-label'), `${side === 'old' ? 'Old' : 'New'} source line 32`);
        for (const line of ['28', '29', '30', '31', '32']) {
          assert.equal(await plusForLine(card, side, line).count(), 1);
        }
      }
      assert.equal(await card.locator('[data-gmr-range="28-32"]:visible').count(), 0);
      const secondCell = cells.filter({ hasText: 'Confirm the watch window.' });
      assert.deepEqual(await secondCell.locator('[data-gmr-range]:visible').allTextContents(), ['35', '36']);
      const secondActions = secondCell.locator('[data-gmr-comment]');
      assert.deepEqual(await secondActions.evaluateAll((controls) => controls.map((control) =>
        control.closest('.gmr-gutter').querySelector('[data-gmr-range]')?.dataset.gmrRange)), ['36']);

      const composer = card.getByRole('textbox', { name: 'Write a comment' });
      const cancel = card.getByRole('button', { name: 'Cancel' });
      for (const [side, line] of [['new', '29'], ['old', '32'], ['new', '32']]) {
        await clickComment(plusForLine(card, side, line));
        await composer.waitFor();
        assert.equal(await card.getByText(`Comment on line ${line}`, { exact: true }).isVisible(), true);
        assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: path, location: `${side}:${line}` });
        await cancel.click();
        await composer.waitFor({ state: 'hidden' });
      }
      for (const side of ['old', 'new']) {
        const item = numberGutter(card, side, '30');
        const separator = numberGutter(card, side, '32');
        if (side === 'old') await dragLineRange(page, separator, item);
        else assert.equal(await dragThroughGutter(page, plusForLine(card, side, '30'), separator), true);
        await composer.waitFor();
        assert.deepEqual((await page.evaluate(() => window.nativeRanges)).at(-1), { side, start: 30, end: 32, file: path });
        assert.equal(await card.getByText('Comment on lines 30–32', { exact: true }).isVisible(), true);
        await cancel.click();
        await composer.waitFor({ state: 'hidden' });
      }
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

    await commentOnSecondSentence(page, 'old');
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

test('Markdown comment actions appear for only the hovered block or item, remain keyboard-accessible, and leave the range gutter usable', async () => {
  const page = await openMr(hosts[0]);
  try {
    const guide = reviewGuide(page);
    const first = numberGutter(guide, 'new', '12');
    const last = numberGutter(guide, 'new', '15');
    const blockAction = plusForLine(guide, 'new', '12');
    const blankAction = plusForLine(guide, 'new', '13-14');
    await blockAction.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    assert.deepEqual(await commentAffordance(blockAction), { opacity: 0, pointerEvents: 'none' });
    assert.deepEqual(await commentAffordance(blankAction), { opacity: 0, pointerEvents: 'none' });
    assert.equal(await blockAction.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return button.contains(hit);
    }), false, 'a concealed action has no pointer hitbox');

    const initialNumber = await first.boundingBox();
    await preview(guide).getByText(/^Begin with the canary environment/).hover();
    assert.equal((await commentAffordance(blockAction)).opacity, 1);
    assert.notEqual((await commentAffordance(blockAction)).pointerEvents, 'none');
    assert.equal((await commentAffordance(blankAction)).opacity, 0);
    const hoveredNumber = await first.boundingBox();
    assert.ok(initialNumber && hoveredNumber, 'the source number remains visible while hovering');
    assert.equal(hoveredNumber.x, initialNumber.x, 'the source number does not move when the action appears');

    await numberGutter(guide, 'new', '13-14').hover();
    assert.equal((await commentAffordance(blankAction)).opacity, 1);
    assert.equal((await commentAffordance(blockAction)).opacity, 0);

    const checklist = serviceChecks(page);
    const nested = plusForLine(checklist, 'new', '8');
    const sibling = plusForLine(checklist, 'new', '9');
    const parent = plusForLine(checklist, 'new', '7');
    await checklist.getByText('Check the new routing marker.', { exact: true }).hover();
    assert.equal((await commentAffordance(nested)).opacity, 1);
    for (const other of [parent, sibling]) {
      assert.deepEqual(await commentAffordance(other), { opacity: 0, pointerEvents: 'none' });
    }

    const existingThread = handbook(page).locator('[data-gmr-thread]').first();
    assert.equal((await commentAffordance(existingThread)).opacity, 1);
    await page.mouse.move(0, 0);
    await first.focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await blockAction.evaluate((button) => document.activeElement === button), true);
    assert.equal((await commentAffordance(blockAction)).opacity, 1);
    await page.keyboard.press('Enter');
    const editor = guide.getByRole('textbox', { name: 'Write a comment' });
    await editor.waitFor();
    assert.equal((await clickedAnchors(page)).at(-1).location, 'new:12');
    await guide.getByRole('button', { name: 'Cancel' }).click();
    await editor.waitFor({ state: 'hidden' });

    await dragLineRange(page, first, last);
    await editor.waitFor();
    assert.deepEqual(await page.evaluate(() => window.nativeRanges), [
      { side: 'new', start: 12, end: 15, file: 'docs/review-guide.md' },
    ]);
  } finally {
    await page.close();
  }
});

test('Raw hides only the decorative added marker on Markdown cards in Classic and Rapid Diffs', async () => {
  for (const origin of [hosts[0], hosts[1], hosts[2]]) {
    const page = await openMr(origin);
    try {
      await waitForView(page, true);
      await view(page).click();
      await waitForView(page, false);

      const card = file(page, 'docs/raw-symbols.md');
      const added = '.diff-td.line_content.new, .rd-line-content[data-change="added"]';
      const removed = '.diff-td.line_content.old, .rd-line-content[data-change="removed"]';
      const source = card.locator(added);
      assert.equal(await changeMarker(source), 'none');
      assert.equal(await source.textContent(), '+ Literal Markdown bullet');
      assert.equal(await changeMarker(card.locator(removed)), '"-"');
      assert.equal(await changeMarker(file(page, 'config.txt').locator(added)), '"+"');
      assert.equal(await changeMarker(file(page, 'docs/unavailable.md').locator(added)), 'none', 'Raw still styles .md if Markdown content is unavailable');

      if (origin === hosts[2]) {
        const number = card.locator('td.rd-line-number[data-position="new"][data-change="added"] a[data-line-number="3"]');
        assert.equal(await number.textContent(), '3');
        await number.hover();
        await card.locator('[data-new-discussion-toggle]').click();
      } else {
        const side = card.locator('[data-fixture-side="new"][data-fixture-line="3"]');
        assert.equal(await side.locator('a[data-linenumber="3"]').textContent(), '3');
        await side.getByRole('button', { name: 'Add a comment to this line' }).click();
      }
      await card.getByRole('textbox', { name: 'Write a comment' }).waitFor();
      assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: 'docs/raw-symbols.md', location: 'new:3' });
      await card.getByRole('button', { name: 'Cancel' }).click();
      await view(page).click();
      await waitForView(page, true);

      await page.evaluate(() => history.pushState(null, '', location.pathname.replace(/\/diffs$/, '')));
      await view(page).waitFor({ state: 'hidden' });
      assert.equal(await changeMarker(source), '"+"', 'the native mark is restored outside Changes');
    } finally {
      await page.close();
    }
  }
});

for (const fixture of [
  { origin: hosts[0], renderer: 'Classic Inline', start: 'plus', card: reviewGuide, path: 'docs/review-guide.md', side: 'new', from: 12, to: 15 },
  { origin: hosts[1], renderer: 'Classic Split', start: 'number', card: reviewGuide, path: 'docs/review-guide.md', side: 'new', from: 12, to: 15 },
  { origin: hosts[2], renderer: 'Rapid Inline', start: 'plus', card: serviceChecks, path: 'docs/service-checks.md', side: 'new', from: 7, to: 9 },
  { origin: hosts[2], renderer: 'Rapid Split', start: 'number', card: serviceChecks, path: 'docs/service-checks.md', side: 'old', from: 7, to: 9 },
]) {
  test(`${fixture.renderer} holds a range from ${fixture.start} while the pointer drifts through and releases in the gutter`, async () => {
    const page = await openMr(fixture.origin);
    try {
      const card = fixture.card(page);
      if (fixture.renderer === 'Rapid Split') {
        await chooseNativeLayout(page, 'Side-by-side');
        await card.locator('[data-gmr-preview="split"]').waitFor();
      }
      const first = numberGutter(card, fixture.side, String(fixture.from));
      const last = numberGutter(card, fixture.side, String(fixture.to));
      const action = plusForLine(card, fixture.side, String(fixture.from));
      const editor = card.getByRole('textbox', { name: 'Write a comment' });

      if (fixture.start === 'plus') {
        await clickComment(action);
        await editor.waitFor();
        assert.equal((await clickedAnchors(page)).at(-1).location, `${fixture.side}:${fixture.from}`);
        await card.getByRole('button', { name: 'Cancel' }).click();
        await editor.waitFor({ state: 'hidden' });
      }
      const beforeDrag = (await clickedAnchors(page)).length;
      const painted = await dragThroughGutter(page, fixture.start === 'plus' ? action : first, last);
      assert.equal(painted, true, 'the end gutter is highlighted before releasing the held mouse button');
      await editor.waitFor();
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), [
        { side: fixture.side, start: fixture.from, end: fixture.to, file: fixture.path },
      ]);
      assert.deepEqual((await clickedAnchors(page)).slice(beforeDrag), [
        { type: 'comment', file: fixture.path, location: fixture.renderer.startsWith('Rapid')
          ? `${fixture.side}:${fixture.from}-${fixture.to}` : `${fixture.side}:${fixture.to}` },
      ]);
      assert.equal(await card.getByText(`Comment on lines ${fixture.from}–${fixture.to}`, { exact: true }).isVisible(), true);
    } finally {
      await page.close();
    }
  });
}

test('table source rows retain semantics, copy cleanly and align their gutters when cells wrap', async () => {
  const page = await openMr(hosts[0]);
  try {
    const card = sourceRowsGuide(page);
    const table = preview(card).getByRole('table').filter({ hasText: 'Passed' });
    const header = table.locator('thead tr[data-gmr-source-line="5"]');
    const body = table.locator('tbody tr[data-gmr-source-line]');
    await header.waitFor();
    assert.deepEqual(await header.getByRole('columnheader').allTextContents(), ['Check', 'Result']);
    assert.deepEqual(await body.evaluateAll((rows) => rows.map((row) => Number(row.dataset.gmrSourceLine))), [7, 8, 9]);
    assert.deepEqual(await body.first().getByRole('cell').allTextContents(), ['Health', 'Passed']);
    const gutter = numberGutter(card, 'new', '9').locator('xpath=..');
    assert.equal(await gutter.getAttribute('data-gmr-source-kind'), 'table');
    assert.equal(await header.getByRole('columnheader', { name: 'Result' }).evaluate((element) => getComputedStyle(element).textAlign), 'right');
    assert.equal(await card.locator('[data-gmr-source-gutter="6"]').count(), 0);

    const selected = (await selectedText(table)).replace(/\s+/g, ' ').trim();
    assert.equal(selected, 'Check Result Health Passed Canary Checked Deployment The owner confirmed the production dashboard and checked that every downstream consumer is ready.');

    await table.getByRole('cell', { name: 'Passed', exact: true }).hover();
    assert.equal((await commentAffordance(plusForLine(card, 'new', '7'))).opacity, 1);
    assert.equal((await commentAffordance(plusForLine(card, 'new', '8'))).opacity, 0);

    const wrapRow = body.last();
    const desktop = await wrapRow.boundingBox();
    await page.setViewportSize({ width: 420, height: 900 });
    await page.waitForFunction(({ row, gutter, before }) => {
      const bounds = row.getBoundingClientRect();
      const number = gutter.getBoundingClientRect();
      return bounds.height > before + 12 && Math.abs(bounds.top - number.top) < 8 && number.right < bounds.left;
    }, { row: await wrapRow.elementHandle(), gutter: await gutter.elementHandle(), before: desktop.height });
    assert.equal(await header.getByRole('columnheader', { name: 'Result' }).evaluate((element) => getComputedStyle(element).textAlign), 'right');
  } finally {
    await page.close();
  }
});

test('table header and data actions use exact native old/new rows, and separators remain Raw-only', async () => {
  for (const origin of [hosts[1], hosts[2]]) {
    const page = await openMr(origin);
    try {
      const rapid = origin === hosts[2];
      const card = sourceRowsGuide(page);
      if (rapid) await chooseNativeLayout(page, 'Side-by-side');
      await card.locator('[data-gmr-preview="split"]').waitFor();
      const editor = card.getByRole('textbox', { name: 'Write a comment' });
      for (const [side, line] of [['old', 5], ['new', 7]]) {
        await clickComment(plusForLine(card, side, String(line)));
        await editor.waitFor();
        assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: 'docs/source-rows-guide.md', location: `${side}:${line}` });
        await card.getByRole('button', { name: 'Cancel' }).click();
        await editor.waitFor({ state: 'hidden' });
      }

      const side = rapid ? 'old' : 'new';
      const start = rapid ? numberGutter(card, side, '8') : plusForLine(card, side, '7');
      const end = numberGutter(card, side, rapid ? '7' : '8');
      assert.equal(await dragThroughGutter(page, start, end), true);
      await editor.waitFor();
      assert.equal(await card.getByText('Comment on lines 7–8', { exact: true }).isVisible(), true);
      const range = { side, start: 7, end: 8, file: 'docs/source-rows-guide.md' };
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), [range]);
      await card.getByRole('button', { name: 'Cancel' }).click();
      await editor.waitFor({ state: 'hidden' });

      await clickLineRange(numberGutter(card, 'new', '5'), numberGutter(card, 'new', '7'));
      await card.getByRole('status').filter({ hasText: /range|Raw/i }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.nativeRanges), [range]);
      assert.equal(await editor.count(), 0);

      await numberGutter(card, 'new', '9').locator('xpath=..').locator('[data-gmr-thread]').click();
      await card.getByText('Existing GitLab comment', { exact: false }).waitFor();
      assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'thread', file: 'docs/source-rows-guide.md', location: 'new:9' });

      await view(page).click();
      await waitForView(page, false);
      if (rapid) {
        const number = card.locator('td.rd-line-number[data-position="new"][data-change="added"] a[data-line-number="6"]');
        assert.equal(await number.locator('xpath=../..').locator('.rd-line-content[data-change="added"]').textContent(), '| :--- | ---: |');
        await number.hover();
        await card.locator('[data-new-discussion-toggle]').click();
      } else {
        const rawSide = card.locator('[data-fixture-line="6"][data-fixture-side="new"]');
        assert.equal(await rawSide.locator('.line_content').textContent(), '| :--- | ---: |');
        await rawSide.getByRole('button', { name: 'Add a comment to this line' }).click();
      }
      await editor.waitFor();
      assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: 'docs/source-rows-guide.md', location: 'new:6' });
      await editor.fill('Keep this separator draft.');
      await view(page).click();
      await waitForView(page, true);
      await editor.waitFor();
      assert.equal(await editor.inputValue(), 'Keep this separator draft.');
      assert.equal(await preview(card).isVisible(), false);
      await card.getByRole('button', { name: 'Cancel' }).press('Enter');
      await editor.waitFor({ state: 'hidden' });
      await preview(card).waitFor({ state: 'visible' });
    } finally {
      await page.close();
    }
  }
});

test('safe multiline paragraphs, quotes and list continuations retain exact source rows and a usable fallback', async () => {
  const page = await openMr(hosts[1]);
  try {
    const card = sourceRowsGuide(page);
    const rendered = preview(card);
    const prose = rendered.locator('p').filter({ hasText: 'a final verification.' });
    await prose.waitFor();
    assert.deepEqual(await prose.locator('[data-gmr-source-line]').evaluateAll((rows) => rows.map((row) => Number(row.dataset.gmrSourceLine))), [13, 14, 15]);
    const strong = prose.locator('[data-gmr-source-line="14"]');
    assert.equal(await strong.evaluate((row) => Boolean(row.closest('strong') || row.querySelector('strong'))), true);
    assert.equal((await selectedText(prose)).replace(/\s+/g, ' ').trim(), 'The service is ready for a final verification. Keep the updated fallback window open.');
    assert.equal(await rendered.locator('blockquote [data-gmr-source-line="20"]').filter({ hasText: 'latest' }).textContent(), 'Record the latest approval.');
    assert.equal(await rendered.locator('li [data-gmr-source-line="25"]').filter({ hasText: 'candidate' }).textContent(), 'Add the candidate deployment link.');

    const editor = card.getByRole('textbox', { name: 'Write a comment' });
    for (const [side, line] of [['old', 13], ['new', 14], ['new', 20], ['old', 25], ['new', 26]]) {
      const target = numberGutter(card, side, String(line));
      assert.equal(await target.count(), 1);
      assert.equal(await target.locator('xpath=..').getAttribute('data-gmr-source-kind'), 'prose');
      await clickComment(plusForLine(card, side, String(line)));
      await editor.waitFor();
      assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: 'docs/source-rows-guide.md', location: `${side}:${line}` });
      await card.getByRole('button', { name: 'Cancel' }).click();
      await editor.waitFor({ state: 'hidden' });
    }

    const fallback = rendered.locator('p').filter({ hasText: 'deploy stage' });
    assert.equal(await fallback.locator('code').textContent(), 'deploy stage');
    assert.equal(await fallback.locator('[data-gmr-source-line]').count(), 0);
    await clickComment(plusForLine(card, 'new', '29-30'));
    await card.locator('[data-gmr-line][data-gmr-side="new"]').filter({ hasText: 'stage` command label.' }).click();
    await editor.waitFor();
    assert.deepEqual((await clickedAnchors(page)).at(-1), { type: 'comment', file: 'docs/source-rows-guide.md', location: 'new:30' });
  } finally {
    await page.close();
  }
});

test('Markdown blank rows occupy exactly one ordinary text line without neighboring padding', async () => {
  for (const origin of [hosts[0], hosts[1]]) {
    const page = await openMr(origin);
    try {
      const rendered = preview(sourceRowsGuide(page));
      await rendered.getByText('Paragraph after whitespace.', { exact: true }).first().waitFor();
      const metrics = await rendered.evaluate((root) => {
        const before = [...root.querySelectorAll('p')].find((paragraph) => paragraph.textContent === 'Paragraph before whitespace.');
        const after = [...root.querySelectorAll('p')].find((paragraph) => paragraph.textContent === 'Paragraph after whitespace.');
        const blanks = [...root.querySelectorAll('.gmr-blank')];
        const rows = [...new Set(blanks.map((cell) => cell.closest('.gmr-row')))];
        return {
          line: Number.parseFloat(getComputedStyle(before).lineHeight),
          cells: blanks.map((cell) => cell.getBoundingClientRect().height),
          rows: rows.map((row) => row.getBoundingClientRect().height),
          gap: after.getBoundingClientRect().top - before.getBoundingClientRect().bottom,
        };
      });
      assert.equal(metrics.cells.length, 2);
      assert.equal(metrics.rows.length, origin === hosts[0] ? 2 : 1);
      assert.ok([...metrics.cells, ...metrics.rows].every((height) => Math.abs(height - metrics.line) < 1), JSON.stringify(metrics));
      assert.ok(Math.abs(metrics.gap - metrics.rows.reduce((sum, height) => sum + height, 0)) < 2, JSON.stringify(metrics));
      const grouped = preview(reviewGuide(page)).locator('.gmr-blank');
      assert.equal(await grouped.count(), 2);
      assert.ok(await grouped.evaluateAll((cells, height) => cells.every((cell) => Math.abs(cell.getBoundingClientRect().height - height) < 1), metrics.line));
    } finally {
      await page.close();
    }
  }
});

test('inline word highlights preserve Markdown and show list context once', async () => {
  for (const host of hosts.slice(0, 2)) {
    const page = await openMr(host);
    try {
      const rendered = preview(file(page, 'docs/review-guide.md'));
      const oldLine = rendered.getByText('Collect the staging test results.', { exact: true });
      const newLine = rendered.locator('li').filter({ hasText: 'Collect the staging and smoke-test results.' });
      await newLine.first().waitFor();
      assert.equal(await oldLine.count(), 1);
      assert.deepEqual(await newLine.locator('.gmr-inline-added').allTextContents(), ['and smoke-']);
      const removal = rendered.locator('.gmr-removed p').filter({ hasText: 'Put the test result' });
      assert.ok((await removal.locator('.gmr-inline-removed').allTextContents()).includes('test'));
      assert.equal(await rendered.locator('code').filter({ hasText: /^release\.yaml$/ }).count(), host === hosts[0] ? 1 : 2);
      assert.equal(await rendered.locator('code').filter({ hasText: /^release\.yaml$/ }).locator('span').count(), 0);
      assert.equal(await newLine.locator('.gmr-full-line-change').count(), 0);
      assert.equal(await newLine.evaluate(node => node.classList.contains('gmr-full-line-change')), false);
      const addedHeading = preview(file(page, 'docs/operations-checklist.md'))
        .getByRole('heading', { name: 'Rehearse a rollback' });
      assert.equal(await addedHeading.evaluate(node => !!node.closest('.gmr-added .gmr-full-line-change')), true);
      const fullWidth = await addedHeading.evaluate(node => {
        const cell = node.closest('.gmr-cell');
        const stripe = cell.querySelector(':scope > .gmr-full-line-background');
        const bounds = cell.getBoundingClientRect();
        const background = stripe?.getBoundingClientRect();
        return background && Math.abs(background.left - bounds.left) <= 1
          && Math.abs(background.right - bounds.right) <= 1 && background.height > 0;
      });
      assert.equal(fullWidth, true);
      const table = preview(handbook(page));
      assert.equal(await table.locator('.gmr-removed td.gmr-full-line-change').filter({ hasText: /^off$/ }).count(), 1);
      assert.equal(await table.locator('.gmr-added td.gmr-full-line-change').filter({ hasText: /^on$/ }).count(), 1);
    } finally {
      await page.close();
    }
  }
});
