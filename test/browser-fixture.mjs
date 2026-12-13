import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Native wrappers and data attributes mirror GitLab CE's classic Vue diff
// components and the Rapid Diffs server-rendered table and gutter controls.
export const hosts = [
  'https://unified.gitlab.test', 'https://split.gitlab.test',
  'https://rapid.gitlab.test', 'https://rapid-merge.gitlab.test',
];
export const mrPath = '/group/project/-/merge_requests/12/diffs';
const apiPath = '/api/v4/projects/group%2Fproject/merge_requests/12';
const refs = { base_sha: 'a'.repeat(40), start_sha: 'b'.repeat(40), head_sha: 'c'.repeat(40) };
const mergeRefs = { base_sha: 'd'.repeat(40), start_sha: 'e'.repeat(40), head_sha: 'f'.repeat(40) };
const uploadToken = '0123456789abcdef'.repeat(2);
const version = {
  id: 1,
  base_commit_sha: refs.base_sha,
  start_commit_sha: refs.start_sha,
  head_commit_sha: refs.head_sha,
};

const readme = {
  path: 'docs/handbook.md',
  old: [
    '# Handbook', '', 'First old sentence', 'Second old sentence', '',
    '| Setting | Value |', '| --- | --- |', '| launch | off |', '',
    '```sh', 'npm test', '```',
  ],
  changes: { 3: 'First new sentence', 4: 'Second new sentence', 8: '| launch | on |' },
  discussion: 8,
};
const guide = {
  path: 'docs/review-guide.md',
  old: [
    '# Deployment review guide', '',
    'Use this guide to review a small service rollout. Read the plan before you open the release dashboard and keep the change request handy for anything you want to discuss.', '',
    '## Preparation', '',
    '- Collect the staging test results.',
    '- Check `release.yaml` and the assigned reviewer.', '',
    '## Rollout and recovery', '',
    'Begin with the test environment. Confirm the new service can answer a normal request and wait for the deployment dashboard to show the same result.', '', '  ',
    'Write down the dashboard link before rolling out to production.', '',
    '### Verification', '',
    '| Check | Expected result |', '| --- | --- |',
    '| Health endpoint | A successful response |',
    '| Error rate | Within the normal range |', '',
    'Review the alerts with the on-call engineer. Confirm someone can watch the release until the next handover.', '',
    '## Handoff', '',
    'Put the test result and the rollback owner in the release ticket. Include enough context for the next person to make sense of the deployment without opening every individual job.', '',
    '- Add the monitoring link.',
    '- Note which regions were updated.',
    '- Send the release summary.', '',
    'Keep the earlier application version available until the observation window ends.',
  ],
  changes: {
    7: '- Collect the staging and smoke-test results.',
    12: 'Begin with the canary environment. Confirm the new service can answer a normal request and wait for the deployment dashboard to show the same result.',
    13: '  ',
    14: '',
    15: 'Write down the dashboard link and the rollback owner before rolling out to production.',
    22: '| Error rate | Within one percentage point of baseline |',
    28: 'Put the result and rollback owner in the release ticket. Include enough context for the next person to understand the rollout without opening every individual job.',
    32: '- Send the release summary in the operations channel.',
  },
  hunks: [[1, 24], [26, 34]],
};
const newGuide = {
  path: 'docs/operations-checklist.md',
  old: [],
  current: [
    ...guide.old.map((line, i) => guide.changes[i + 1] ?? line), '',
    '## Rehearse a rollback', '',
    'Before starting a rehearsal, ask someone else to follow the same instructions. Write down any step that only makes sense if you already know which service account or dashboard to use.', '',
    '1. Restore the known-good release in staging.',
    '2. Verify that the application is answering requests.',
    '3. Save the monitoring link with the deployment notes.', '',
    '## Record the outcome', '',
    'Create a short record with the commit, the rollout window and the name of the person who approved it.', '',
    '| Field | Example |', '| --- | --- |',
    '| Rollout window | Tuesday afternoon |',
    '| Owner | Release lead |',
    '| Final result | Staging and canary checks passed |', '',
    'Keep failure modes in the recovery guide where the next on-call engineer can find them.',
  ],
};
const codeAndLists = {
  path: 'docs/service-checks.md',
  old: [
    '# Service checks', '',
    'Use these examples to prepare the rollout. Record the environment, what you verified, and where the next reviewer can find the results if they need to repeat a check.', '',
    '## Checklist', '',
    '- Prepare the original deployment plan.',
    '  - Check the old routing marker.',
    '  - Attach the baseline dashboard.',
    '- Review the original deployment log.',
    '  Add the old note to the ticket.', '',
    '3. Record the original service response.',
    '4. Update the old runbook.',
    '   1. Confirm the old alert destination.',
    '5. Pin the original incident channel.', '',
    '## Smoke tests', '',
    '```sql',
    "SELECT name FROM jobs WHERE status = 'queued';",
    '```', '',
    '```go',
    'package release',
    'func ready() bool { return false }',
    '```', '',
    '```python',
    'def healthy(name):',
    '    return name != ""',
    '```', '',
    '```bash',
    '# Check the rollout',
    'printf \'%s\\n\' "Waiting"',
    '```', '',
    '```example-unrecognized',
    '<svg onload="window.gmrFixtureUnsafe = true">marker</svg>',
    '```', '',
    'Use an example endpoint when sharing these examples.',
    '', '## Task markers', '',
    '- [ ] Verify the rollout owner.',
    '- [x] Record the expected result.',
    '', '## Notes', '',
    '- Check the safety switch.', '',
    '- Save the test summary.', '',
    'Share this brief after the review.',
  ],
  changes: {
    7: '- Prepare the canary deployment plan.',
    8: '  - Check the new routing marker.',
    9: '  - Attach the updated dashboard.',
    10: '- Review the canary deployment log.',
    11: '  Add the new note to the ticket.',
    13: '3. Record the canary service response.',
    14: '4. Update the reviewed runbook.',
    15: '   1. Confirm the paging destination.',
    16: '5. Pin the support incident channel.',
    21: "SELECT name FROM jobs WHERE status = 'ready';",
    26: 'func ready() bool { return true }',
    31: '    return name == "ready"',
    36: 'printf \'%s\\n\' "<script>window.gmrFixtureUnsafe = true</script>"',
    43: '![External badge](https://img.example.test/badge.png) [unsafe link](javascript:alert%281%29) <img src="https://img.example.test/literal.png" onerror="window.gmrFixtureUnsafe = true">',
    47: '- [x] Verify the rollout owner.',
    52: '- Recheck the safety switch.',
    53: '  ',
  },
};
const listingGuide = {
  path: 'docs/listing-guide.md',
  old: [
    '# Listing review', '', '## Schema check', '',
    '```sql',
    'SELECT region, count(*)',
    'FROM deployment_jobs',
    '  ',
    "WHERE status = 'queued'",
    'GROUP BY region, zone, service, deployment_owner, change_window_identifier, current_release_channel;',
    '```', '',
    '- Confirm the release gate.', '',
    '  ```go',
    '  package rollout',
    '  ',
    '  func ready() bool {',
    '      return false',
    '  }',
    '  ```', '',
    '> ```sql',
    '> SELECT /* baseline',
    '>   status marker */ state',
    '> FROM rollouts;',
    '> ```', '',
    'Run the checks before you continue.', '',
    '- ```sql',
    '  SELECT current_date;',
    '  ```',
  ],
  changes: {
    6: 'SELECT region, sum(failed)',
    8: '',
    9: "WHERE status = 'ready'",
    15: '  ```golang',
    19: '      return true',
    24: '> SELECT /* candidate',
    25: '>   verification status */ state',
    32: '  SELECT current_timestamp;',
  },
};
const sourceRowsGuide = {
  path: 'docs/source-rows-guide.md',
  old: [
    '# Data review', '', '## Release checks', '',
    '| Check | Status |',
    '| --- | --- |',
    '| Health | Waiting |',
    '| Canary | Unverified |',
    '| Deployment | The owner will review the production dashboard and confirm the downstream consumers are ready. |', '',
    '## Narrative', '',
    'The service is **waiting for',
    'review from the team.**  ',
    'Keep the fallback window open.', '',
    '## Reviewer note', '',
    '> The baseline dashboard is ready.',
    '> Record the previous approval.', '',
    '## Rollout reminders', '',
    '- Confirm the release owner.',
    '  Add the original deployment link.  ',
    '  Keep the first verification date.',
    '- Continue the review.', '',
    'Use the `release',
    'state` command label.', '',
    'Paragraph before whitespace.',
    ' ',
    'Paragraph after whitespace.',
  ],
  changes: {
    5: '| Check | Result |',
    6: '| :--- | ---: |',
    7: '| Health | Passed |',
    8: '| Canary | Checked |',
    9: '| Deployment | The owner confirmed the production dashboard and checked that every downstream consumer is ready. |',
    13: 'The service is **ready for',
    14: 'a final verification.**  ',
    15: 'Keep the updated fallback window open.',
    19: '> The candidate dashboard is ready.',
    20: '> Record the latest approval.',
    24: '- Confirm the canary reviewer.',
    25: '  Add the candidate deployment link.  ',
    26: '  Keep the updated verification date.',
    29: 'Use the `deploy',
    30: 'stage` command label.',
    33: '',
  },
  discussion: 9,
};
const mediaGuide = {
  path: 'docs/media-guide.md',
  old: [
    '# Rollout assets', '',
    '- ![Baseline chart](assets/chart.png)',
    '- Verify the baseline reading.', '',
    '## Walkthrough', '',
    '[Baseline video](assets/walkthrough.webm)', '',
    '[Baseline audio](assets/alert.wav)', '',
    '[Remote walkthrough](https://media.example.test/walkthrough.webm)', '',
    '![Remote alert](https://media.example.test/alert.wav)', '',
    '![Remote chart](https://media.example.test/chart.png)', '',
    '![Unavailable chart](assets/missing.png)', '',
    '![HTML decoy](assets/html-decoy.png)', '',
    '<video src="https://media.example.test/raw-html.webm" onerror="window.gmrFixtureUnsafe = true"></video>', '',
    '[Open the reference](https://media.example.test/report.html)', '',
    `![Baseline attachment](/uploads/${uploadToken}/chart.png)`, '',
    '![Redirect decoy](https://media.example.test/redirect.png)', '',
    '[![Linked clip](assets/linked.webm)](https://media.example.test/linked-reference.html)', '',
    '![Broken image](assets/broken.png)',
  ],
  changes: {
    3: '- ![Candidate chart](assets/chart.png)',
    4: '- Verify the candidate reading.',
    8: '![Candidate video](assets/walkthrough.webm)',
    10: '[Candidate audio](assets/alert.wav)',
    26: `![Candidate attachment](/uploads/${uploadToken}/chart.png)`,
  },
};
const collapsed = {
  path: 'docs/collapsed.md',
  old: ['# Collapsed document', '', 'Original section.'],
  changes: { 3: 'Revised section.' },
  collapsed: true,
};
const regular = {
  path: 'config.txt',
  old: ['unformatted value'],
  changes: { 1: 'different unformatted value' },
};
const rawSymbols = {
  path: 'docs/raw-symbols.md',
  old: ['# Raw markers', '', '- Previous Markdown bullet'],
  changes: { 3: '+ Literal Markdown bullet' },
};
const checklistSpacing = {
  path: 'docs/checklist-spacing.md',
  old: [
    ...guide.old.slice(0, 26), '',
    '1. Open the release ticket.',
    '2. Check the staging dashboard.',
    '3. Record the release owner.',
    '4. Send the rollout summary.',
    ' ',
    'Keep a copy of the previous checklist.', '',
    '1. Review the test notes.',
    '2. Confirm the monitoring window.', '',
    'Archive the latest test record.',
  ],
  changes: {
    28: '1. Open the change ticket.',
    29: '2. Check the canary dashboard.',
    30: '3. Record the on-call owner.',
    31: '4. Send the final rollout summary.',
    32: '',
    36: '2. Confirm the watch window.',
  },
};
const unavailable = {
  path: 'docs/unavailable.md',
  old: ['# Unavailable document', '', 'Old unavailable line'],
  changes: { 3: 'New unavailable line' },
  unavailable: true,
};
const files = [readme, guide, newGuide, codeAndLists, listingGuide, sourceRowsGuide, mediaGuide, rawSymbols, checklistSpacing, collapsed, regular, unavailable];
const mergeFiles = files.map((file) => file !== readme ? file : {
  ...file,
  old: file.old.map((line, i) => i === 3 ? 'Second synthetic old sentence' : line),
  changes: { ...file.changes, 4: 'Second synthetic new sentence' },
});

function linearRows(file) {
  if (file.current) return file.current.map((text, i) => ({ new: i + 1, type: 'new', text }));
  return file.old.flatMap((source, i) => {
    const line = i + 1;
    if (!(line in file.changes)) return [{ old: line, new: line, text: source }];
    const first = line === 1 || !(line - 1 in file.changes);
    if (!first) return [];

    const old = [];
    const current = [];
    for (let changed = line; changed in file.changes; changed++) {
      old.push({ old: changed, type: 'old', text: file.old[changed - 1] });
      current.push({ new: changed, type: 'new', text: file.changes[changed] });
    }
    return [...old, ...current];
  });
}

function visibleHunks(file) {
  const rows = linearRows(file);
  return (file.hunks ?? [[1, (file.current ?? file.old).length]]).map(([start, end]) => ({
    start,
    end,
    rows: rows.filter((row) => (row.old ?? row.new) >= start && (row.old ?? row.new) <= end),
  }));
}

function apiDiff(file) {
  const hunks = visibleHunks(file).map(({ start, end, rows }) => {
    const count = end - start + 1;
    const lines = rows.map(({ type, text }) => `${{ old: '-', new: '+' }[type] ?? ' '}${text}`);
    const oldRange = file.current ? '0,0' : `${start},${count}`;
    return `@@ -${oldRange} +${start},${count} @@\n${lines.join('\n')}\n`;
  });
  return {
    old_path: file.path,
    new_path: file.path,
    a_mode: file.current ? '0' : '100644',
    b_mode: '100644',
    new_file: Boolean(file.current),
    renamed_file: false,
    deleted_file: false,
    diff: hunks.join(''),
  };
}

function escapeHtml(text) {
  return String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function fileHash(file) {
  return createHash('sha1').update(file.path).digest('hex');
}

export const deepLink = `#${fileHash(readme)}_0_8`;

function gutter(file, row, physicalSide) {
  const line = row[row.type];
  if (row.type === 'new' && line === file.discussion) {
    return `<div data-testid="${physicalSide}-discussions" class="diff-comment-avatar-holders">
      <span data-native-thread="${line}"><img class="diff-comment-avatar js-diff-comment-avatar" alt="Existing discussion"></span>
    </div>`;
  }
  return `<div role="button" tabindex="0" draggable="true" class="js-add-diff-note-button" data-testid="${physicalSide}-comment-button" data-native-comment="${row.type}:${line}" aria-label="Add a comment to this line">+</div>`;
}

function lineNumber(line, id, first) {
  return `<div class="diff-line-num${first ? ' old_line' : ' new_line'}"${first ? ' data-testid="left-line-number"' : ''}>${line ? `<a data-linenumber="${line}" href="#${id}">${line}</a>` : ''}</div>`;
}

function sideCell(file, row, physicalSide, split = false) {
  const hash = fileHash(file);
  const id = `${hash}_${row.old ?? 0}_${row.new ?? 0}`;
  // Split models older GitLab releases that predate data-interop-* attributes.
  const interop = row.type && !split ? `data-interop-type="${row.type}" data-interop-line="${row[row.type]}"` : '';
  const right = physicalSide === 'right';
  const coordinates = row.type ? `data-fixture-side="${row.type}" data-fixture-line="${row[row.type]}"` : '';
  return `<div data-testid="${physicalSide}-side" id="${id}" ${interop} ${coordinates}>
    ${row.type ? gutter(file, row, physicalSide) : ''}
    ${right ? '' : lineNumber(row.old, id, true)}${!split || right ? lineNumber(row.new, id, false) : ''}
    <div class="diff-td line_content ${row.type ?? ''}" data-testid="${physicalSide}-content"><span class="line">${escapeHtml(row.text)}</span></div>
  </div>`;
}

function classicHunk(file, rows, split) {
  return split ? parallelRows(rows).map(([left, right]) => {
    const blank = (area) => `<div data-testid="${area}-side" class="empty-cell"></div>`;
    return `<div class="diff-grid-row diff-tr line_holder">${left ? sideCell(file, left, 'left', true) : blank('left')}${right ? sideCell(file, right, 'right', true) : blank('right')}</div>`;
  }).join('') : rows.map((row) => `<div class="diff-grid-row diff-tr line_holder">${sideCell(file, row, 'left')}</div>`).join('');
}

function gridHtml(file, split) {
  const body = visibleHunks(file).map(({ rows }, i) => {
    const boundary = i ? '<div class="diff-grid-row diff-tr match expansion">…</div>' : '';
    return boundary + classicHunk(file, rows, split);
  }).join('');
  return `<div class="diff-content"><div class="diff-viewer"><div class="diff-grid diff-table text-file${split ? '' : ' inline-diff-view'}" data-native-grid>${body}</div></div></div>`;
}

function parallelRows(rows) {
  const pairs = [];
  const removed = [];
  const added = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) pairs.push([removed[i], added[i]]);
    removed.length = 0;
    added.length = 0;
  }
  for (const row of rows) {
    if (row.type === 'old') removed.push(row);
    else if (row.type === 'new') added.push(row);
    else {
      flush();
      pairs.push([{ ...row, new: undefined }, { ...row, old: undefined }]);
    }
  }
  flush();
  return pairs;
}

function cardsHtml(split) {
  return files.map((file) => `<div class="diff-file file-holder${file.collapsed ? '' : ' has-body'}" data-path="${file.path}" id="${fileHash(file)}">
    <div data-testid="file-title-container" class="js-file-title file-title">
      <div class="file-header-content">
        <button data-native-collapse aria-label="${file.collapsed ? 'Expand' : 'Collapse'} file" aria-expanded="${!file.collapsed}">▾</button>
        <a data-testid="file-title" href="#${fileHash(file)}"><span class="file-title-name" data-testid="file-name-content">${file.path}</span></a>
      </div>
    </div>
    <div data-testid="content-area" class="diff-content">${file.collapsed ? '' : gridHtml(file, split)}</div>
    <template data-native-inline-template>${gridHtml(file, false)}</template>
    <template data-native-split-template>${gridHtml(file, true)}</template>
  </div>`).join('');
}

function compareSettings(split) {
  return `<div class="gl-new-dropdown">
    <button type="button" class="js-show-diff-settings" aria-label="Diff settings" aria-haspopup="listbox" aria-controls="fixture-compare-settings" aria-expanded="false" data-testid="base-dropdown-toggle">Diff settings</button>
    <div id="fixture-compare-settings" class="gl-new-dropdown-panel" data-testid="base-dropdown-menu" hidden>
      <div class="gl-new-dropdown-inner">
        <p data-testid="listbox-header-text">Compare changes</p>
        <ul role="listbox" aria-label="Compare changes">
          <li role="presentation"><button type="button" role="option" tabindex="-1" data-native-layout="split" data-testid="listbox-item-parallel" aria-selected="${split}">Side-by-side</button></li>
          <li role="presentation"><button type="button" role="option" tabindex="-1" data-native-layout="unified" data-testid="listbox-item-inline" aria-selected="${!split}">Inline</button></li>
        </ul>
        <div class="gl-border-t gl-px-4 gl-pb-2 gl-pt-4">
          <div class="gl-form-checkbox custom-control custom-checkbox" data-testid="show-whitespace"><input type="checkbox" class="custom-control-input" id="fixture-whitespace" data-fixture-native-setting checked><label class="custom-control-label" for="fixture-whitespace">Show whitespace changes</label></div>
          <div class="gl-form-checkbox custom-control custom-checkbox" data-testid="file-by-file"><input type="checkbox" class="custom-control-input" id="fixture-file-by-file" data-fixture-native-setting><label class="custom-control-label" for="fixture-file-by-file">Show one file at a time</label></div>
        </div>
      </div>
    </div>
  </div>`;
}

// GitLab's Classic and Rapid Diffs both mount SettingsDropdown/GlCollapsibleListbox.
function installCompareSettings(changeLayout) {
  const toggle = () => document.querySelector('.js-show-diff-settings');
  const panel = () => document.getElementById(toggle().getAttribute('aria-controls'));
  const options = () => [...panel().querySelectorAll('[role="option"]')];
  let generation = 0;
  window.nativeViewSettings = [];

  function focusOption(option) {
    for (const candidate of options()) candidate.tabIndex = candidate === option ? 0 : -1;
    option.focus();
  }

  function close(refocus) {
    panel().hidden = true;
    toggle().setAttribute('aria-expanded', 'false');
    if (refocus) toggle().focus();
  }

  function open() {
    panel().hidden = false;
    toggle().setAttribute('aria-expanded', 'true');
    focusOption(panel().querySelector('[role="option"][aria-selected="true"]'));
  }

  window.remountCompareSettings = () => {
    const previous = panel();
    const replacement = previous.cloneNode(true);
    replacement.id = `fixture-compare-settings-${++generation}`;
    replacement.querySelector('[data-gmr-view-setting]')?.remove();
    previous.replaceWith(replacement);
    toggle().setAttribute('aria-controls', replacement.id);
  };

  document.addEventListener('click', (event) => {
    if (toggle().contains(event.target)) {
      if (panel().hidden) open();
      else close(true);
      return;
    }
    const option = event.target.closest('[data-native-layout]');
    if (option && panel().contains(option)) {
      for (const candidate of options()) candidate.setAttribute('aria-selected', String(candidate === option));
      changeLayout(option.dataset.nativeLayout === 'split');
      close(true);
    } else if (!panel().hidden && !panel().contains(event.target)) {
      close(false);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (panel().hidden || !panel().contains(event.target)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    if (!event.target.matches('[role="option"]')) return;
    const items = options();
    const previous = items.indexOf(event.target);
    const next = { ArrowUp: previous - 1, ArrowDown: previous + 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focusOption(items[(next + items.length) % items.length]);
  });

  document.addEventListener('change', (event) => {
    if (event.target.matches('[data-fixture-native-setting]')) {
      window.nativeViewSettings.push({ id: event.target.id, checked: event.target.checked });
    }
  });
}

function pageScript() {
  return `
    window.nativeActions = [];
    window.nativeRanges = [];
    let split = document.head.dataset.split === 'true';
    function noteHolder(row) {
      let holder = row.nextElementSibling;
      if (!holder?.matches('.diff-grid-comments')) {
        holder = document.createElement('div');
        holder.className = 'diff-grid-comments';
        holder.dataset.testid = 'notes-holder';
        row.after(holder);
      }
      return holder;
    }
    function rangeOptions(row, side) {
      const direction = split && side === 'new' ? 'right' : 'left';
      const index = !split && side === 'new' ? 1 : 0;
      const options = [];
      for (let candidate = row; candidate && !candidate.matches('.match'); candidate = candidate.previousElementSibling) {
        const cell = candidate.querySelector('[data-testid="' + direction + '-side"]');
        const link = cell?.querySelectorAll('.diff-line-num')[index]?.querySelector('a[data-linenumber]');
        if (!link || (cell.dataset.fixtureSide && cell.dataset.fixtureSide !== side)) continue;
        const prefix = cell.dataset.fixtureSide ? side === 'old' ? '-' : '+' : '';
        const line = Number(link.dataset.linenumber);
        options.unshift('<option value="[object Object]" data-fixture-coordinate="' + line + '">' + prefix + line + '</option>');
      }
      return options.join('');
    }
    function openComment(row, side, end) {
      const holder = noteHolder(row);
      if (split && !holder.childElementCount) holder.innerHTML = '<div></div><div></div>';
      const area = split ? holder.children[side === 'old' ? 0 : 1] : holder;
      if (!area.querySelector('textarea')) {
        const cell = row.querySelector('[data-fixture-side="' + side + '"][data-fixture-line="' + end + '"]');
        area.innerHTML = '<div class="discussion-form-container"><div><label for="comment-line-start" data-fixture-range-title>Comment on line ' + end + '</label> <span class="gl-form-select-wrapper"><select id="comment-line-start" class="gl-form-select">' + rangeOptions(row, side) + '</select></span></div><form data-line-code="' + cell.id + '" class="edit-note common-note-form diff-comment-form discussion-form"><textarea aria-label="Write a comment"></textarea><div><button type="button">Comment</button> <button type="button" class="js-close-discussion-note-form" data-testid="cancel" data-fixture-close-form>Cancel</button></div></form></div>';
        const select = area.querySelector('#comment-line-start');
        select.selectedIndex = select.options.length - 1;
        select.addEventListener('change', () => {
          const start = Number(select.selectedOptions[0]?.dataset.fixtureCoordinate);
          if (!Number.isInteger(start) || start >= end) return;
          const file = row.closest('.diff-file').dataset.path;
          area.querySelector('[data-fixture-range-title]').textContent = 'Comment on lines ' + start + '–' + end;
          window.nativeRanges.push({ side, start, end, file });
        });
      }
      area.querySelector('textarea').focus();
    }
    function replaceGrid(card) {
      const area = card.querySelector('[data-testid="content-area"]');
      const tpl = card.querySelector(split ? '[data-native-split-template]' : '[data-native-inline-template]');
      area.replaceChildren(tpl.content.cloneNode(true));
    }
    (${installCompareSettings.toString()})((newSplit) => {
      split = newSplit;
      for (const card of document.querySelectorAll('.diff-file.has-body')) replaceGrid(card);
    });
    document.addEventListener('click', (event) => {
      const closeForm = event.target.closest('[data-fixture-close-form]');
      if (closeForm) {
        closeForm.closest('.discussion-form-container')?.remove();
        return;
      }
      const collapse = event.target.closest('[data-native-collapse]');
      if (collapse) {
        const card = collapse.closest('.diff-file');
        const expanded = card.classList.toggle('has-body');
        collapse.setAttribute('aria-expanded', expanded);
        collapse.setAttribute('aria-label', expanded ? 'Collapse file' : 'Expand file');
        if (expanded) replaceGrid(card);
        else card.querySelector('[data-testid="content-area"]').replaceChildren();
        return;
      }
      const comment = event.target.closest('[data-native-comment]');
      const thread = event.target.closest('[data-native-thread]');
      if (!comment && !thread) return;
      const control = comment ?? thread;
      const card = control.closest('.diff-file');
      const location = control.dataset.nativeComment ?? 'new:' + control.dataset.nativeThread;
      window.nativeActions.push({ type: comment ? 'comment' : 'thread', file: card.dataset.path, location });
      const row = control.closest('.line_holder');
      if (comment) {
        const [side, line] = location.split(':');
        openComment(row, side, Number(line));
      } else {
        const holder = noteHolder(row);
        holder.innerHTML = '<div class="discussion-notes diff-discussions"><ul data-discussion-id="thread-8" class="notes"><li id="note_88">Existing GitLab comment <button>Reply</button> <button>Resolve thread</button></li></ul></div>';
        control.innerHTML = '<button class="diff-notes-collapse js-diff-comment-avatar" aria-label="Hide comments">−</button>';
      }
    });
    if (location.hash) {
      const initialTarget = document.getElementById(location.hash.slice(1));
      initialTarget?.scrollIntoView();
      initialTarget?.querySelector('[data-native-thread] img')?.click();
    }
  `;
}

const themeStyles = `
  :root { --fixture-page: #f7f7f9; --fixture-panel: #fff; --fixture-border: #d3d4d7; --fixture-text:#25262b; --fixture-muted:#696a72; --fixture-link:#1068bf; }
  :root[data-fixture-scheme="dark"] { --fixture-page:#18191c; --fixture-panel:#24252a; --fixture-border:#44464f; --fixture-text:#eaebed; --fixture-muted:#b1b2b9; --fixture-link:#8dc5ff; color-scheme:dark; }
  :root {
    --gl-background-color-default: var(--fixture-panel); --gl-text-color-default: var(--fixture-text); --gl-text-color-subtle: var(--fixture-muted);
    --gl-border-color-default: var(--fixture-border); --gl-border-color-success:#2da778; --gl-border-color-danger:#d7594d;
  }
  body { box-sizing:border-box; font:14px/1.5 system-ui,sans-serif; margin:0 auto; max-width:1100px; padding:1.5rem; color:var(--fixture-text); background:var(--fixture-page); }
  button { font:inherit; border:1px solid var(--fixture-border); border-radius:4px; background:var(--fixture-panel); color:inherit; cursor:pointer; padding:.2rem .55rem; }
  a { color:var(--fixture-link); text-decoration:none; }
  .gl-new-dropdown { position:relative; }
  .gl-new-dropdown-panel:not([hidden]) { position:absolute; z-index:20; background:var(--fixture-panel); border:1px solid var(--fixture-border); border-radius:4px; padding:.75rem; min-width:15rem; }
  .gl-new-dropdown-panel ul { margin:.25rem 0; list-style:none; padding:0; }
  .gl-new-dropdown-panel [data-testid="listbox-header-text"] { margin:0; font-weight:bold; }
  .file-holder, .rd-diff-file { display:block; border:1px solid var(--fixture-border); border-radius:6px; margin:1rem 0; background:var(--fixture-panel); }
  .file-title, .rd-diff-file header { background:var(--fixture-page); border-block-end:1px solid var(--fixture-border); padding:.5rem .75rem; }
  .diff-td.line_content.new::before, .rd-line-content[data-change="added"]::before { content:"+"; }
  .diff-td.line_content.old::before, .rd-line-content[data-change="removed"]::before { content:"-"; }
  .rd-diff-file header h2 { font-size:1rem; margin:.1rem 0; }
  .md table { border-collapse:collapse; }
  .md :is(th,td) { border:1px solid var(--fixture-border); padding:.3rem .6rem; }
  form { padding:.65rem; background:var(--fixture-panel); }
  form label { display:grid; gap:.3rem; }
  textarea { width:min(35rem,95%); height:4rem; margin-bottom:.4rem; border:1px solid var(--fixture-border); border-radius:4px; resize:vertical; background:var(--fixture-page); color:inherit; }
`;

function htmlPage(split) {
  return `<!DOCTYPE html>
  <html><head data-split="${split}"><meta charset="utf-8"><title>GitLab merge request fixture</title>
    <style>
      ${themeStyles}
      .line_holder {display:flex; width:100%; min-height:2em;}
      .line_holder > div {flex:1; display:flex; gap:.3em;}
      .line_holder .line_content {font-family:monospace; white-space:pre;}
      .diff-grid-comments {padding:.5rem; min-height:3em;}
      .js-add-diff-note-button,.js-diff-comment-avatar {cursor:pointer;}
      .diff-comment-avatar {min-width:16px; height:16px; cursor:pointer;}
    </style></head>
    <body><main id="diffs-app"><div id="diffs">
      <div class="diff-files-changed">${compareSettings(split)}</div>
      <div class="diffs-container">${cardsHtml(split)}</div>
    </div></main><script>${pageScript()}</script></body></html>`;
}

function rapidLineNumber(row, side, id) {
  const line = row?.[side];
  const change = { old: 'removed', new: 'added' }[row?.type] ?? (row ? 'no-change' : 'empty');
  return `<td class="rd-line-number" data-position="${side}" data-change="${change}">${line ? `<a class="rd-line-link" data-line-number="${line}" href="#${id}">${line}</a>` : ''}</td>`;
}

function rapidLineContent(row, side) {
  const change = { old: 'removed', new: 'added' }[row?.type] ?? (row ? 'no-change' : 'empty');
  return `<td class="rd-line-content" data-change="${change}"${side ? ` data-position="${side}"` : ''}><pre class="rd-line-text">${escapeHtml(row?.text ?? '')}</pre></td>`;
}

function rapidHunk(file, rows, split) {
  const displayRows = split ? parallelRows(rows) : rows.map((row) => [row]);
  return displayRows.map(([left, right]) => {
    const row = left ?? right;
    const id = `${fileHash(file)}_${row.old ?? 0}_${row.new ?? 0}`;
    const cells = split ? `${rapidLineNumber(left, 'old', id)}${rapidLineContent(left, 'old')}${rapidLineNumber(right, 'new', id)}${rapidLineContent(right, 'new')}`
      : `${rapidLineNumber(row, 'old', id)}${rapidLineNumber(row, 'new', id)}${rapidLineContent(row)}`;
    const discussionRow = (right ?? left)?.type === 'new' && (right ?? left)?.new === file.discussion
      ? `<tr data-discussion-row="true">${split ? '<td colspan="2"></td>' : ''}<td colspan="${split ? 2 : 3}"><div data-gutter-toggle data-fixture-discussion-line="${file.discussion}"><button type="button" data-testid="gutter-avatar">Existing discussion</button></div></td></tr>`
      : '';
    return `<tr id="${id}" data-hunk-lines="true" class="rd-hunk-lines">${cells}</tr>${discussionRow}`;
  }).join('');
}

function rapidTable(file, split) {
  const body = visibleHunks(file).map(({ rows }, i) => {
    const boundary = i ? `<tr class="rd-hunk-header" data-hunk-header="true"><td colspan="${split ? 4 : 3}">…</td></tr>` : '';
    return `<tbody>${boundary}${rapidHunk(file, rows, split)}</tbody>`;
  }).join('');
  return `<table class="rd-text-view-root" data-native-grid>${body}</table>`;
}

function rapidCards(split, displayedFiles, displayedRefs) {
  return displayedFiles.map((file) => {
    const metadata = { old_path: file.path, new_path: file.path, viewer: split ? 'text_parallel' : 'text_inline', diff_refs: displayedRefs };
    return `<diff-file data-file-data="${escapeHtml(JSON.stringify(metadata))}" data-fixture-path="${file.path}">
      <article class="rd-diff-file" data-virtual="${metadata.viewer}"><header><h2>${file.path}</h2></header>
        <details data-file-body ${file.collapsed ? '' : 'open'}><summary>Diff file</summary>
          <div class="rd-diff-file-body" data-testid="rd-diff-file-body">${rapidTable(file, split)}</div>
        </details><diff-file-mounted></diff-file-mounted>
      </article>
      <template data-native-inline-template>${rapidTable(file, false)}</template>
      <template data-native-split-template>${rapidTable(file, true)}</template>
    </diff-file>`;
  }).join('');
}

function rapidScript() {
  return `
    window.nativeActions = [];
    window.nativeRanges = [];
    const root = document.querySelector('[data-rapid-diffs]');
    const toggle = root.querySelector('[data-new-discussion-toggle]');
    let activeDrag;
    function sourceCoordinate(row, side) {
      const link = row?.querySelector('[data-position="' + side + '"] a[data-line-number]');
      return Number(link?.dataset.lineNumber) || null;
    }
    function nativeToggleCell(row, side, split) {
      return split ? row.querySelector('td.rd-line-number[data-position="' + side + '"]') : row.firstElementChild;
    }
    function highlightRange(card, start, end) {
      for (const row of card.querySelectorAll('[data-highlight]')) delete row.dataset.highlight;
      if (start === end) start.dataset.highlight = 'start end';
      else {
        start.dataset.highlight = 'start';
        end.dataset.highlight = 'end';
      }
    }
    root.addEventListener('mouseover', (event) => {
      if (activeDrag) return;
      const link = event.target.closest('a[data-line-number]');
      const cell = link?.parentElement;
      const row = cell?.parentElement;
      const card = row?.closest('diff-file');
      if (!cell || !card) return;
      const split = JSON.parse(card.dataset.fileData).viewer === 'text_parallel';
      const target = nativeToggleCell(row, cell.dataset.position, split);
      toggle.hidden = false;
      if (toggle.parentElement === target) return;
      target.append(toggle);
      toggle.lineRange = {start: {type: cell.dataset.position, [cell.dataset.position + '_line']: Number(link.dataset.lineNumber)}};
      toggle.dataset.fixtureLocation = cell.dataset.position + ':' + link.dataset.lineNumber;
    });
    toggle.addEventListener('dragstart', (event) => {
      const row = toggle.closest('[data-hunk-lines]');
      const card = row?.closest('diff-file');
      const side = toggle.dataset.fixtureLocation?.split(':')[0];
      if (!row || !card || !side) return;
      event.dataTransfer?.setData('text/plain', '');
      activeDrag = { row, end: row, card, side };
      toggle.dataset.dragging = '';
      card.dataset.lineRangeDragging = '';
      highlightRange(card, row, row);
    });
    root.addEventListener('dragover', (event) => {
      if (!activeDrag) return;
      event.preventDefault();
      const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-hunk-lines]');
      if (row?.closest('diff-file') !== activeDrag.card || !sourceCoordinate(row, activeDrag.side)) return;
      const { row: anchor, card } = activeDrag;
      if (anchor.parentElement !== row.parentElement) return;
      activeDrag.end = row;
      const [first, last] = [anchor, row].sort((a, b) => a.rowIndex - b.rowIndex);
      highlightRange(card, first, last);
    });
    toggle.addEventListener('dragend', () => {
      if (!activeDrag) return;
      const { row, end, card, side } = activeDrag;
      activeDrag = undefined;
      delete toggle.dataset.dragging;
      delete card.dataset.lineRangeDragging;
      for (const row of card.querySelectorAll('[data-highlight]')) delete row.dataset.highlight;
      const [first, last] = [row, end].sort((a, b) => a.rowIndex - b.rowIndex);
      const start = sourceCoordinate(first, side);
      const finish = sourceCoordinate(last, side);
      const split = JSON.parse(card.dataset.fileData).viewer === 'text_parallel';
      nativeToggleCell(last, side, split).append(toggle);
      toggle.hidden = false;
      toggle.lineRange = { start: { [side + '_line']: start }, end: { [side + '_line']: finish } };
      toggle.dataset.fixtureLocation = side + ':' + start + '-' + finish;
      window.nativeRanges.push({ side, start, end: finish, file: card.dataset.fixturePath });
      toggle.click();
    });
    (${installCompareSettings.toString()})((split) => {
      root.prepend(toggle);
      toggle.hidden = true;
      for (const card of root.querySelectorAll('diff-file')) {
        const meta = JSON.parse(card.dataset.fileData);
        meta.viewer = split ? 'text_parallel' : 'text_inline';
        card.dataset.fileData = JSON.stringify(meta);
        card.querySelector('.rd-diff-file').dataset.virtual = meta.viewer;
        const template = card.querySelector(split ? '[data-native-split-template]' : '[data-native-inline-template]');
        card.querySelector('.rd-diff-file-body').replaceChildren(template.content.cloneNode(true));
      }
    });
    root.addEventListener('click', (event) => {
      const closeForm = event.target.closest('[data-fixture-close-form]');
      if (closeForm) {
        closeForm.closest('form')?.remove();
        return;
      }
      const comment = event.target.closest('[data-new-discussion-toggle]');
      const thread = event.target.closest('[data-gutter-toggle]');
      const control = comment ?? thread;
      if (!control) return;
      const card = control.closest('diff-file');
      if (!card) return;
      window.nativeActions.push({ type: comment ? 'comment' : 'thread', file: card.dataset.fixturePath,
        location: comment?.dataset.fixtureLocation ?? 'new:' + thread.dataset.fixtureDiscussionLine });
      if (thread) {
        thread.innerHTML = '<button type="button" data-testid="collapse-toggle">Hide discussion</button>';
        thread.after(Object.assign(document.createElement('span'), {textContent: 'Existing GitLab comment'}));
        return;
      }
      const row = control.closest('tr');
      let holder = row.nextElementSibling;
      if (holder?.dataset.discussionRow !== 'true') {
        holder = document.createElement('tr');
        holder.dataset.discussionRow = 'true';
        row.after(holder);
      }
      const split = JSON.parse(card.dataset.fileData).viewer === 'text_parallel';
      if (!holder.childElementCount) holder.innerHTML = split ? '<td colspan="2"></td><td colspan="2"></td>' : '<td colspan="3"></td>';
      const area = holder.children[split && comment.dataset.fixtureLocation.startsWith('new') ? 1 : 0];
      const lines = comment.dataset.fixtureLocation.split(':')[1];
      const label = lines.includes('-') ? 'Comment on lines ' + lines.replace('-', '–') : 'Comment on line ' + lines;
      if (!area.querySelector('textarea')) area.innerHTML = '<form><label>' + label + '<textarea aria-label="Write a comment"></textarea></label><div><button type="button">Comment</button> <button type="button" data-fixture-close-form>Cancel</button></div></form>';
      area.querySelector('textarea').focus();
    });
  `;
}

function rapidHtmlPage(merged) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>GitLab Rapid Diffs fixture</title>
    <style>${themeStyles} TD{min-width:2em;padding:.2em} .rd-text-view-root{width:100%} [hidden]{display:none!important}
      .rd-diff-file[data-virtual] { content-visibility:auto; contain-intrinsic-size:auto 380px; will-change:transform; }
    </style>
    </head><body><article data-rapid-diffs class="rd-app">
      <header class="rd-app-header"><div data-view-settings>${compareSettings(false)}</div></header>
      <button data-new-discussion-toggle data-testid="new_discussion_toggle" draggable="true" hidden>Add comment</button>
      <div data-diffs-list>${rapidCards(false, merged ? mergeFiles : files, merged ? mergeRefs : refs)}</div>
      </article><script>${rapidScript()}</script></body></html>`;
}

export const mediaHost = 'https://media.example.test';

export function repositoryAssetPath(name, side, synthetic = false) {
  const commits = synthetic ? mergeRefs : refs;
  const before = side === 'old';
  const project = before || synthetic ? 'group/project' : 'fork/project';
  return `/${project}/-/raw/${before ? commits.base_sha : commits.head_sha}/docs/assets/${name}`;
}

export function uploadedChartPath(side) {
  return `/-/project/${side === 'old' ? 42 : 23}/uploads/${uploadToken}/chart.png`;
}

async function serveMedia(route, name, side) {
  const media = {
    'chart.png': [side === 'old' ? 'baseline.png' : 'candidate.png', 'image/png'],
    'linked.webm': ['walkthrough.webm', 'video/webm'],
    'walkthrough.webm': ['walkthrough.webm', 'video/webm'],
    'alert.wav': ['alert.wav', 'audio/wav'],
  }[name];
  if (!media) {
    if (name === 'redirect.png') return route.fulfill({ status: 302, headers: { location: `${mediaHost}/unexpected.png`, 'access-control-allow-origin': '*' } });
    if (name === 'html-decoy.png') {
      return route.fulfill({ contentType: 'text/html', body: '<script>window.gmrFixtureUnsafe = true</script>' });
    }
    if (name === 'broken.png') return route.fulfill({ contentType: 'image/png', body: 'invalid PNG bytes' });
    return route.fulfill({ status: 404 });
  }
  const [filename, contentType] = media;
  const body = await readFile(new URL(`./browser-assets/${filename}`, import.meta.url));
  const headers = { 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' };
  const requested = route.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
  if (requested) {
    const start = Number(requested[1]);
    const end = Math.min(requested[2] ? Number(requested[2]) : body.length - 1, body.length - 1);
    if (start > end) return route.fulfill({ status: 416, headers: { ...headers, 'content-range': `bytes */${body.length}` } });
    return route.fulfill({ status: 206, contentType, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${body.length}` }, body: body.subarray(start, end + 1) });
  }
  return route.fulfill({ contentType, headers, body });
}

export async function registerFixtureRoutes(context) {
  await context.route(`${mediaHost}/**`, async (route) => {
    const url = new URL(route.request().url());
    return serveMedia(route, url.pathname.slice(1), 'new');
  });
  await context.route('https://*.gitlab.test/**', async (route) => {
    const url = new URL(route.request().url());
    const { pathname } = url;
    if (pathname === mrPath) {
      const body = hosts.indexOf(url.origin) >= 2 ? rapidHtmlPage(url.origin === hosts[3]) : htmlPage(url.origin === hosts[1]);
      return route.fulfill({ contentType: 'text/html', body });
    }
    const asset = pathname.match(/\/docs\/assets\/([^/]+)$/)?.[1];
    if (asset) {
      for (const side of ['old', 'new']) {
        if (pathname === repositoryAssetPath(asset, side, url.origin === hosts[3])) return serveMedia(route, asset, side);
      }
      return route.fulfill({ status: 404 });
    }
    for (const side of ['old', 'new']) {
      if (pathname === uploadedChartPath(side)) return serveMedia(route, 'chart.png', side);
    }
    if (pathname === apiPath) {
      return route.fulfill({ json: { source_project_id: 23, target_project_id: 42, diff_refs: refs } });
    }
    if (pathname === `${apiPath}/versions`) {
      return route.fulfill({ json: [version] });
    }
    if (pathname === `${apiPath}/versions/1`) {
      return route.fulfill({ json: { ...version, diffs: files.map(apiDiff) } });
    }
    if (pathname === '/api/v4/projects/23') {
      return route.fulfill({ json: { path_with_namespace: 'fork/project' } });
    }
    if (url.origin === hosts[3] && pathname === '/api/v4/projects/42/repository/compare'
      && url.searchParams.get('from') === mergeRefs.base_sha && url.searchParams.get('to') === mergeRefs.head_sha
      && url.searchParams.get('straight') === 'true') {
      return route.fulfill({ json: { commit: { id: mergeRefs.head_sha }, compare_timeout: false, diffs: mergeFiles.map(apiDiff) } });
    }
    const match = pathname.match(/^\/api\/v4\/projects\/(23|42)\/repository\/files\/(.+)\/raw$/);
    if (match) {
      const ref = url.searchParams.get('ref');
      const merged = url.origin === hosts[3] && match[1] === '42' && [mergeRefs.base_sha, mergeRefs.head_sha].includes(ref);
      const file = (merged ? mergeFiles : files).find((item) => item.path === decodeURIComponent(match[2]));
      const current = merged ? ref === mergeRefs.head_sha : match[1] === '23';
      const validRef = merged || ref === (current ? refs.head_sha : refs.base_sha);
      if (file && validRef && !file.unavailable) {
        if (file.current && !current) return route.fulfill({ status: 404 });
        const text = (file.current ?? file.old.map((line, i) => (current ? file.changes[i + 1] ?? line : line))).join('\n');
        return route.fulfill({ contentType: 'text/plain', body: `${text}\n` });
      }
    }
    return route.fulfill({ status: 404, json: { message: '404 Not Found' } });
  });
}
