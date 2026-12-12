import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMarkdownRows, loadMarkdownFile, loadMarkdownReview, loadNativeMarkdownReview } from '../src/diff';

test('preserves complete table, multiline paragraph, and fence with exact changed lines', () => {
  const before = [
    '# Instructions', '', 'A short', 'paragraph.', '', '| Name | Value |', '| --- | --- |',
    '| A | old |', '| B | old |', '', '```sh', 'echo old', '```', '', 'End.', '',
  ].join('\n');
  const after = before.replace('paragraph.', '**paragraph**.')
    .replaceAll('| old |', '| new |').replace('echo old', 'echo new');
  const patch = [
    '@@ -4 +4 @@', '-paragraph.', '+**paragraph**.',
    '@@ -8,2 +8,2 @@', '-| A | old |', '-| B | old |', '+| A | new |', '+| B | new |',
    '@@ -12 +12 @@', '-echo old', '+echo new', '',
  ].join('\n');
  const rows = buildMarkdownRows(before, after, patch);
  assert.deepEqual(rows.map(row => row.kind), ['context', 'change', 'change', 'change', 'context']);
  assert.deepEqual(rows[1].old?.anchors, [{ side: 'old', line: 4, text: 'paragraph.' }]);
  assert.match(rows[1].current?.html ?? '', /A short\n<strong>paragraph<\/strong>/);
  assert.equal(rows[2].old?.startLine, 6);
  assert.equal(rows[2].old?.endLine, 9);
  assert.match(rows[2].current?.html ?? '', /<table>[\s\S]*<td>new<\/td>[\s\S]*<\/table>/);
  assert.deepEqual(rows[2].current?.anchors.map(anchor => anchor.line), [8, 9]);
  assert.match(rows[3].current?.html ?? '', /<pre><code class="hljs language-sh"><span class="hljs-built_in">echo<\/span> new/);
});

test('maps each changed line to its most specific ordered or nested list item', () => {
  const before = '3. First item\n   continuation old\n   - Nested **old**\n     continuation old\n4. Next old\n';
  const after = before.replaceAll('old', 'new');
  const patch = [
    '@@ -2,4 +2,4 @@', '-   continuation old', '-   - Nested **old**', '-     continuation old', '-4. Next old',
    '+   continuation new', '+   - Nested **new**', '+     continuation new', '+4. Next new', '',
  ].join('\n');
  const [row] = buildMarkdownRows(before, after, patch);
  assert.match(row.current?.html ?? '', /<ol start="3">\n<li data-gmr-list-item="1">[\s\S]*<ul>\n<li data-gmr-list-item="2">/);
  assert.deepEqual(row.current?.listItems?.map(item => [
    item.id, item.startLine, item.endLine, item.ownEndLine, item.depth, item.anchors.map(anchor => anchor.line),
  ]), [['1', 1, 4, 2, 0, [2]], ['2', 3, 4, 4, 1, [3, 4]], ['3', 5, 5, 5, 0, [5]]]);
  assert.deepEqual(row.old?.anchors.map(anchor => anchor.line), [2, 3, 4, 5]);
  assert.deepEqual(row.current?.anchors.map(anchor => anchor.line), [2, 3, 4, 5]);
});

test('excludes trailing child items from the parent label but includes direct prose after nested items', () => {
  const childrenLast = '- Parent\n  - First child\n  - Second child\n- Next\n';
  const withDirectProse = childrenLast.replace('- Next', '\n  Parent continuation\n- Next');
  const range = (source: string) => buildMarkdownRows(source, source, '')[0].current?.listItems?.map(
    item => [item.startLine, item.endLine, item.ownEndLine],
  );
  assert.deepEqual(range(childrenLast), [[1, 3, 1], [2, 2, 2], [3, 3, 3], [4, 4, 4]]);
  assert.deepEqual(range(withDirectProse), [[1, 5, 5], [2, 2, 2], [3, 3, 3], [6, 6, 6]]);
});

test('keeps list IDs stable across source shifts and excludes trailing separator lines from item ranges', () => {
  const list = '- First\n  continuation\n\n- Second\n\nNext paragraph\n';
  const inserted = buildMarkdownRows(list, `# Title\n\n${list}`, '@@ -0,0 +1,2 @@\n+# Title\n+\n');
  const shifted = inserted.find(row => row.current?.listItems);
  assert.equal(shifted?.kind, 'context');
  assert.deepEqual(shifted?.old?.listItems?.map(item => [item.id, item.startLine, item.endLine]), [
    ['1', 1, 2], ['2', 4, 4],
  ]);
  assert.deepEqual(shifted?.current?.listItems?.map(item => [item.id, item.startLine, item.endLine]), [
    ['1', 3, 4], ['2', 6, 6],
  ]);

  const [row] = buildMarkdownRows(list, list.replace('\n\n', '\n \n'), '@@ -3 +3 @@\n-\n+ \n');
  assert.ok(row.current?.anchors.some(anchor => anchor.line === 3));
  assert.equal(row.current?.listItems?.flatMap(item => item.anchors).length, 0);
});

test('renders disabled task lists and GFM-style autolinks without interpreting escaped task markers', () => {
  const content = '- [ ] **Open**\n  - [x] Done\n- [x]via\n- \\[x] Escaped\n\nwww.example.com\n';
  const rendered = buildMarkdownRows(content, content, '').map(row => row.current?.html).join('');
  assert.equal(rendered.match(/<input type="checkbox"/g)?.length, 2);
  assert.match(rendered, /type="checkbox"[^>]+disabled> <strong>Open<\/strong>/);
  assert.match(rendered, /type="checkbox"[^>]+disabled checked> Done/);
  assert.match(rendered, /\[x\]via/);
  assert.match(rendered, /\[x\] Escaped/);
  assert.match(rendered, /href="http:\/\/www\.example\.com"/);
});

test('highlights only packaged languages and keeps unknown fence code and info text inert', () => {
  const examples = {
    SQL: 'SELECT 1 FROM example;',
    go: 'func main() {}',
    python: 'def run(): pass',
    bash: 'echo done',
    zsh: 'echo done',
    sh: 'echo done',
  };
  for (const [label, code] of Object.entries(examples)) {
    const source = `\`\`\`${label}\n${code}\n\`\`\`\n`;
    const html = buildMarkdownRows(source, source, '')[0].current?.html ?? '';
    assert.ok(html.includes(`class="hljs language-${label}"`), `Missing highlight for ${label}`);
    assert.match(html, /<span class="hljs-/);
  }
  const unknown = '```other"onclick="alert(1)\n<script src="https://remote.test">&</script>\n```\n';
  const html = buildMarkdownRows(unknown, unknown, '')[0].current?.html ?? '';
  assert.match(html, /&lt;script/);
  assert.doesNotMatch(html, /<script| onclick="|hljs-/);
  assert.match(html, /language-other&quot;onclick=&quot;/);
});

test('aligns context across an insertion and keeps zero-index hunks on the right side', () => {
  const before = '# Original\n\nContext.\n';
  const rows = buildMarkdownRows(before, `# New\n\n${before}`, '@@ -0,0 +1,2 @@\n+# New\n+\n');
  assert.deepEqual(rows.map(row => row.kind), ['change', 'change', 'context', 'context']);
  assert.equal(rows[0].old, null);
  assert.deepEqual(rows[1].current?.anchors, [{ side: 'new', line: 2, text: '' }]);
  assert.equal(rows[1].current?.blank, true);
  assert.equal(rows[1].current?.html, '');
  assert.equal(rows[2].old?.startLine, 1);
  assert.equal(rows[2].current?.startLine, 3);

  const deleted = buildMarkdownRows('Text', '', '@@ -1 +0,0 @@\n-Text\n\\ No newline at end of file\n');
  assert.deepEqual(deleted[0].old?.anchors, [{ side: 'old', line: 1, text: 'Text' }]);
  assert.equal(deleted[0].current, null);
});

test('maps CRLF contents and keeps changed reference definitions addressable', () => {
  const oldSource = '[Reference][name]\r\n\r\n[name]: https://old.test\r\n';
  const newSource = oldSource.replace('old.test', 'new.test');
  const rows = buildMarkdownRows(
    oldSource, newSource, '@@ -3 +3 @@\n-[name]: https://old.test\r\n+[name]: https://new.test\r\n',
  );
  assert.match(rows[0].current?.html ?? '', /href="https:\/\/new.test"/);
  assert.deepEqual(rows[1].current?.anchors, [{ side: 'new', line: 3, text: '[name]: https://new.test' }]);
});

test('marks standalone whitespace separately from changed reference definitions', () => {
  const before = '[name]: https://old.test\n\n  \n';
  const after = '[name]: https://new.test\n \n\t\n';
  const patch = '@@ -1,3 +1,3 @@\n-[name]: https://old.test\n-\n-  \n+[name]: https://new.test\n+ \n+\t\n';
  const [definition, whitespace] = buildMarkdownRows(before, after, patch);
  assert.match(definition.current?.html ?? '', /<pre><code>\[name\]: https:\/\/new.test/);
  assert.equal(definition.current?.blank, false);
  assert.equal(whitespace.old?.blank, true);
  assert.equal(whitespace.current?.blank, true);
  assert.equal(whitespace.old?.html, '');
  assert.equal(whitespace.current?.html, '');
  assert.equal(whitespace.current?.startLine, 2);
  assert.equal(whitespace.current?.endLine, 3);
  assert.deepEqual(whitespace.current?.anchors, [
    { side: 'new', line: 2, text: ' ' },
    { side: 'new', line: 3, text: '\t' },
  ]);
});

test('preserves changed blank lines inside Markdown code blocks', () => {
  const before = '```text\nfirst\n\nlast\n```\n';
  const after = '```text\nfirst\n \nlast\n```\n';
  const rows = buildMarkdownRows(before, after, '@@ -3 +3 @@\n-\n+ \n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].current?.blank, undefined);
  assert.match(rows[0].current?.html ?? '', /<pre><code class="language-text">first\n \nlast\n/);
  assert.deepEqual(rows[0].current?.anchors, [{ side: 'new', line: 3, text: ' ' }]);
});

test('rejects patch text mismatches, bad counts and changes outside included hunks', () => {
  assert.throws(() => buildMarkdownRows('old\n', 'new\n', '@@ -1 +1 @@\n-false\n+new\n'));
  assert.throws(() => buildMarkdownRows('old\n', 'new\n', '@@ -1,2 +1 @@\n-old\n+new\n'));
  assert.throws(() => buildMarkdownRows('a\nb\n', 'c\nd\n', '@@ -1 +1 @@\n-a\n+c\n'));
  assert.throws(() => buildMarkdownRows('a\n', 'a', ''));
});

test('escapes raw HTML and keeps remote images inert', () => {
  const content = [
    '<svg onload="alert(1)"></svg>', '', '![<b>alt</b>](https://external.test/image)', '',
    '[invalid](javascript:alert%281%29)', '',
  ].join('\n');
  const html = buildMarkdownRows(content, content, '').map(row => row.current?.html).join('');
  assert.match(html, /&lt;svg/);
  assert.match(html, /&lt;b&gt;alt&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<svg|<img|https:\/\/external\.test|href="javascript:/i);
});

test('loads a version-pinned fork rename and leaves incomplete files unavailable', async () => {
  const baseSha = 'a'.repeat(40);
  const startSha = 'b'.repeat(40);
  const headSha = 'c'.repeat(40);
  const baseUrl = 'https://gitlab.test/tools/api/v4';
  const mr = `${baseUrl}/projects/team%2Fproject/merge_requests/12`;
  const record = { id: 21, base_commit_sha: baseSha, start_commit_sha: startSha, head_commit_sha: headSha };
  const context = '\n\n[Read more](../README.md#overview)\n';
  const responses = new Map<string, Response>([
    [mr, Response.json({
      target_project_id: 1, source_project_id: 2,
      diff_refs: { base_sha: baseSha, start_sha: startSha, head_sha: headSha },
    })],
    [`${mr}/versions`, Response.json([record])],
    [`${mr}/versions/21`, Response.json({
      ...record,
      diffs: [
        { old_path: 'docs/old.md', new_path: 'docs/new.md', renamed_file: true, diff: '@@ -1 +1 @@\n-old\n+new\n' },
        { old_path: 'large.md', new_path: 'large.md', collapsed: true, diff: '' },
        { old_path: 'index.ts', new_path: 'index.ts' },
      ],
    })],
    [`${baseUrl}/projects/2`, Response.json({ path_with_namespace: 'fork/project' })],
    [`${baseUrl}/projects/1/repository/files/docs%2Fold.md/raw?ref=${baseSha}`, new Response(`old${context}`)],
    [`${baseUrl}/projects/2/repository/files/docs%2Fnew.md/raw?ref=${headSha}`, new Response(`new${context}`)],
  ]);
  const seen: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    assert.equal(options?.credentials, 'same-origin');
    assert.equal(options?.redirect, 'error');
    const url = String(input);
    seen.push(url);
    assert.ok(responses.has(url), `Unexpected fetch ${url}`);
    return responses.get(url)!.clone();
  };

  try {
    const url = new URL('https://gitlab.test/tools/team/project/-/merge_requests/12/diffs');
    const review = await loadMarkdownReview(url, undefined, '/tools');
    assert.equal(review.versionId, 21);
    assert.deepEqual(review.files.map(file => file.newPath), ['docs/new.md', 'large.md']);
    const rows = await loadMarkdownFile(review, review.files[0]);
    assert.equal(rows[0].current?.anchors[0].text, 'new');
    assert.equal(rows[1].kind, 'context');
    assert.ok(rows[1].old?.html.includes(`https://gitlab.test/tools/team/project/-/blob/${baseSha}/README.md#overview`));
    assert.ok(rows[1].current?.html.includes(`https://gitlab.test/tools/fork/project/-/blob/${headSha}/README.md#overview`));
    await assert.rejects(loadMarkdownFile(review, review.files[1]), /complete patch/);
    assert.equal(seen.length, 6);
    url.searchParams.set('diff_id', '18');
    await assert.rejects(loadMarkdownReview(url, undefined, '/tools'), /latest diff version/);
    assert.equal(seen.length, 8);
    url.searchParams.set('commit_id', headSha);
    await assert.rejects(loadMarkdownReview(url, undefined, '/tools'), /full merge request diff/);
    assert.equal(seen.length, 8);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('pins a synthetic native diff to both target repository commits', async () => {
  const apiRoot = 'https://gitlab.test/api/v4';
  const target = `${apiRoot}/projects/7/repository`;
  const nativeRefs = { base_sha: 'd'.repeat(40), start_sha: 'e'.repeat(40), head_sha: 'f'.repeat(40) };
  const review = {
    apiRoot,
    targetProjectId: 7,
    sourceProjectId: 8,
    targetProjectUrl: 'https://gitlab.test/team/project',
    sourceProjectUrl: 'https://gitlab.test/fork/project',
    versionId: 21,
    baseSha: 'a'.repeat(40),
    startSha: 'b'.repeat(40),
    headSha: 'c'.repeat(40),
    files: [],
  };
  const compare = `${target}/compare?from=${nativeRefs.base_sha}&to=${nativeRefs.head_sha}&straight=true`;
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  let timedOut = false;
  let comparedHead = nativeRefs.head_sha;
  globalThis.fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url === compare) return Response.json({
      commit: { id: comparedHead }, compare_timeout: timedOut,
      diffs: [
        { old_path: 'doc.md', new_path: 'doc.md', diff: '@@ -3 +3 @@\n-old\n+new\n' },
        { old_path: 'oversized.md', new_path: 'oversized.md', diff: '', too_large: true },
      ],
    });
    if (url === `${target}/files/doc.md/raw?ref=${nativeRefs.base_sha}`) return new Response('# Title\n\nold\n');
    if (url === `${target}/files/doc.md/raw?ref=${nativeRefs.head_sha}`) return new Response('# Title\n\nnew\n');
    throw new Error(`Unexpected fetch ${url}`);
  };

  try {
    const native = await loadNativeMarkdownReview(review, nativeRefs);
    assert.equal(native.sourceProjectId, 7);
    assert.deepEqual([native.baseSha, native.startSha, native.headSha], Object.values(nativeRefs));
    const rows = await loadMarkdownFile(native, native.files[0]);
    assert.deepEqual(rows[1].old?.anchors, [{ side: 'old', line: 3, text: 'old' }]);
    assert.deepEqual(rows[1].current?.anchors, [{ side: 'new', line: 3, text: 'new' }]);
    await assert.rejects(loadMarkdownFile(native, native.files[1]), /complete patch/);
    assert.equal(requested.length, 3);

    await assert.rejects(loadNativeMarkdownReview(review, { ...nativeRefs, base_sha: 'main' }), /exact commits/);
    assert.equal(requested.length, 3);
    comparedHead = review.headSha;
    await assert.rejects(loadNativeMarkdownReview(review, nativeRefs), /complete comparison/);
    comparedHead = nativeRefs.head_sha;
    timedOut = true;
    await assert.rejects(loadNativeMarkdownReview(review, nativeRefs), /complete comparison/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
