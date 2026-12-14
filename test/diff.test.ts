import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMarkdownRows, isGitLabAssetUrl, loadMarkdownFile, loadMarkdownReview, loadNativeMarkdownReview } from '../src/diff';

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
  assert.match(rows[1].current?.html ?? '', /A short<\/span>\n<span data-gmr-source-row="prose:2"><strong>paragraph<\/strong>/);
  assert.equal(rows[2].old?.startLine, 6);
  assert.equal(rows[2].old?.endLine, 9);
  assert.match(rows[2].current?.html ?? '', /<table>[\s\S]*<td>new<\/td>[\s\S]*<\/table>/);
  assert.deepEqual(rows[2].current?.anchors.map(anchor => anchor.line), [8, 9]);
  assert.match(rows[3].current?.html ?? '', /<code class="hljs language-sh"><span data-gmr-code-line="1:1"><span class="hljs-built_in">echo<\/span> new/);
});

test('projects exact semantic table rows while retaining hidden delimiter anchors', () => {
  const before = '> | Key | Value |\n> | --- | --- |\n> | one | old |\n> | two | keep |\n';
  const after = before.replace('| --- | --- |', '| :--- | --- |').replace('old', 'new');
  const patch = '@@ -2,2 +2,2 @@\n-> | --- | --- |\n-> | one | old |\n+> | :--- | --- |\n+> | one | new |\n';
  const [row] = buildMarkdownRows(before, after, patch);
  for (const block of [row.old, row.current]) {
    assert.deepEqual(block?.sourceRows?.map(source => [source.id, source.kind, source.line, source.anchor?.line]), [
      ['table:1', 'table', 1, undefined], ['table:2', 'table', 3, 3], ['table:3', 'table', 4, undefined],
    ]);
    assert.deepEqual(block?.sourceRowBarriers, [2]);
    assert.deepEqual(block?.anchors.map(anchor => anchor.line), [2, 3]);
    assert.match(block?.html ?? '', /<thead>\n<tr data-gmr-source-row="table:1">/);
    assert.match(block?.html ?? '', /<tbody>\n<tr data-gmr-source-row="table:2">/);
  }
  assert.equal(row.current?.sourceRows?.[1].anchor?.text, '> | one | new |');
  assert.match(row.current?.html ?? '', /<th style="text-align:left">Key<\/th>/);
});

test('projects quote soft and hard breaks with balanced emphasis and an intact one-line link', () => {
  const before = '> **first\n> second**  \n> [last](https://example.test/)\n';
  const after = before.replace('second', 'changed');
  const [row] = buildMarkdownRows(before, after, '@@ -2 +2 @@\n-> second**  \n+> changed**  \n');
  const { current } = row;
  assert.deepEqual(current?.sourceRows?.map(source => [source.id, source.line, source.anchor]), [
    ['prose:1', 1, undefined], ['prose:2', 2, { side: 'new', line: 2, text: '> changed**  ' }], ['prose:3', 3, undefined],
  ]);
  assert.match(current?.html ?? '', /<blockquote>\n<p><span data-gmr-source-row="prose:1"><strong>first<\/strong><\/span>\n/);
  assert.match(current?.html ?? '', /<span data-gmr-source-row="prose:2"><strong>changed<\/strong><\/span><br>\n/);
  assert.match(current?.html ?? '', /<span data-gmr-source-row="prose:3"><a href="https:\/\/example\.test\/">last<\/a><\/span><\/p>/);
});

test('projects each proven paragraph in a loose multiline list and keeps list anchors intact', () => {
  const before = '- Parent **first\n  second**\n\n  Additional paragraph\n  wraps here\n- Next\n';
  const after = before.replace('second', 'new').replace('wraps here', 'edited here');
  const patch = '@@ -2 +2 @@\n-  second**\n+  new**\n@@ -5 +5 @@\n-  wraps here\n+  edited here\n';
  const [row] = buildMarkdownRows(before, after, patch);
  assert.deepEqual(row.current?.sourceRows?.map(source => [source.line, source.anchor?.text]), [
    [1, undefined], [2, '  new**'], [4, undefined], [5, '  edited here'],
  ]);
  assert.deepEqual(row.current?.listItems?.[0].anchors.map(anchor => anchor.line), [2, 5]);
  assert.match(row.current?.html ?? '', /<li data-gmr-list-item="1">\n<p><span data-gmr-source-row="prose:1">/);
  assert.match(row.current?.html ?? '', /<p><span data-gmr-source-row="prose:3">Additional paragraph<\/span>/);
});

test('falls back to intact paragraphs when a physical line break is consumed or a link spans rows', () => {
  const examples = [
    ['A `code\nspan` here\n', /<code>code span<\/code>/],
    ['A [cross\nline](https://example.test/) here\n', /<a href="https:\/\/example\.test\/">cross\nline<\/a>/],
    ['A [label](./page\n"title") rest\n', /<a href=".\/page" title="title">label<\/a>/],
  ] as const;
  for (const [source, intactHtml] of examples) {
    const [row] = buildMarkdownRows(source, source, '');
    assert.equal(row.current?.sourceRows, undefined, source);
    assert.match(row.current?.html ?? '', intactHtml);
  }
  const [modified] = buildMarkdownRows('A `code\nspan` here\n', 'A `code\nnew` here\n', '@@ -2 +2 @@\n-span` here\n+new` here\n');
  assert.equal(modified.current?.sourceRows, undefined);
  assert.deepEqual(modified.current?.anchors, [{ side: 'new', line: 2, text: 'new` here' }]);
});

test('keeps projected row IDs stable across a preceding source shift', () => {
  const source = 'First\nnext\n\n| key |\n| --- |\n| value |\n';
  const shifted = buildMarkdownRows(source, `# Title\n\n${source}`, '@@ -0,0 +1,2 @@\n+# Title\n+\n');
  const context = shifted.filter(row => row.current?.sourceRows);
  assert.deepEqual(context.map(row => row.kind), ['context', 'context']);
  for (const row of context) {
    assert.deepEqual(row.old?.sourceRows?.map(source => source.id), row.current?.sourceRows?.map(source => source.id));
    assert.deepEqual(row.old?.sourceRows?.map(source => source.line + 2), row.current?.sourceRows?.map(source => source.line));
  }
  assert.deepEqual(context[1].current?.sourceRowBarriers, [7]);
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

test('inline bullet list changes keep unchanged siblings as one context row', () => {
  const old = '- Original question\n- Unchanged second\n- Unchanged third\n';
  const current = '- Updated **question**\n- Unchanged second\n- Unchanged third\n';
  const patch = '@@ -1,3 +1,3 @@\n-- Original question\n+- Updated **question**\n - Unchanged second\n - Unchanged third\n';
  const [list] = buildMarkdownRows(old, current, patch);
  assert.equal(list.old?.listItems?.length, 3);
  assert.equal(list.current?.listItems?.length, 3);
  assert.deepEqual(list.inlineList?.map(row => [row.kind, row.old?.startLine, row.current?.startLine]), [
    ['change', 1, 1], ['context', 2, 2], ['context', 3, 3],
  ]);
  assert.deepEqual(list.inlineList?.[0].old?.anchors.map(anchor => [anchor.side, anchor.line]), [['old', 1]]);
  assert.deepEqual(list.inlineList?.[0].current?.anchors.map(anchor => [anchor.side, anchor.line]), [['new', 1]]);
  assert.match(list.inlineList?.[0].current?.html ?? '', /<strong>question<\/strong>/);
});

test('inline bullet list insertion keeps shifted siblings as context', () => {
  const old = '- First\n- Second\n';
  const current = '- First\n- Inserted\n- Second\n';
  const patch = '@@ -1,2 +1,3 @@\n - First\n+- Inserted\n - Second\n';
  const [list] = buildMarkdownRows(old, current, patch);
  assert.deepEqual(list.inlineList?.map(row => [row.kind, row.old?.startLine, row.current?.startLine]), [
    ['context', 1, 1], ['change', undefined, 2], ['context', 2, 3],
  ]);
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
  assert.deepEqual(rows[0].current?.codeListings?.[0].lines.map(line => [line.line, line.html]), [[2, 'first'], [3, ' '], [4, 'last']]);
  assert.deepEqual(rows[0].current?.anchors, [{ side: 'new', line: 3, text: ' ' }]);
  assert.deepEqual(rows[0].current?.codeListings?.[0].lines[1].anchor, { side: 'new', line: 3, text: ' ' });
});

test('excludes changed fence markers from listing lines while retaining exact raw anchors', () => {
  const before = '```sh\nfirst\n\nlast\n```\n';
  const after = '~~~~bash\nfirst\n\nlast\n~~~~\n';
  const patch = '@@ -1 +1 @@\n-```sh\n+~~~~bash\n@@ -5 +5 @@\n-```\n+~~~~\n';
  const [row] = buildMarkdownRows(before, after, patch);
  for (const block of [row.old, row.current]) {
    const listing = block?.codeListings?.[0];
    assert.deepEqual([listing?.startLine, listing?.endLine], [1, 5]);
    assert.deepEqual(listing?.lines.map(line => [line.id, line.line, line.anchor]), [
      ['1:1', 2, undefined], ['1:2', 3, undefined], ['1:3', 4, undefined],
    ]);
    assert.deepEqual(block?.anchors.map(anchor => anchor.line), [1, 5]);
  }

  const empty = '```sh\n```\n';
  const [emptyRow] = buildMarkdownRows(empty, empty.replace('```\n', '`````\n'), '@@ -2 +2 @@\n-```\n+`````\n');
  assert.deepEqual(emptyRow.current?.codeListings?.[0].lines, []);
  assert.deepEqual(emptyRow.current?.anchors.map(anchor => anchor.line), [2]);
});

test('retains exact raw anchors and de-indented body text for nested and indented listings', () => {
  const before = '- Outer\n  > ~~~python\n  > first = 1\n  >\n  > print(first)\n  > ~~~\n';
  const after = before.replace('first = 1', 'first = 2');
  const [nested] = buildMarkdownRows(before, after, '@@ -3 +3 @@\n-  > first = 1\n+  > first = 2\n');
  const quote = nested.current?.codeListings?.[0];
  assert.deepEqual([quote?.startLine, quote?.endLine], [2, 6]);
  assert.deepEqual(quote?.lines.map(line => line.line), [3, 4, 5]);
  assert.match(quote?.lines[0].html ?? '', /^first = /);
  assert.deepEqual(quote?.lines[0].anchor, { side: 'new', line: 3, text: '  > first = 2' });
  assert.equal(quote?.lines[1].html, '');

  const indentedBefore = '    old\n\n\tfinish\n\nAfter\n';
  const indentedAfter = indentedBefore.replace('old', 'new');
  const [indented] = buildMarkdownRows(indentedBefore, indentedAfter, '@@ -1 +1 @@\n-    old\n+    new\n');
  assert.deepEqual(indented.current?.codeListings?.[0].lines.map(line => [line.id, line.line, line.html]), [
    ['1:1', 1, 'new'], ['1:2', 2, ''], ['1:3', 3, 'finish'],
  ]);
  assert.deepEqual(indented.current?.codeListings?.[0].lines[0].anchor, { side: 'new', line: 1, text: '    new' });
});

test('handles unclosed fences and physical final blanks without introducing copy newlines', () => {
  const unclosed = '> ~~~~\n> ~~~\n>';
  const closed = '> ~~~~\n> ~~~\n> ~~~~';
  const bare = '~~~\nwithout final LF';
  const context = (source: string) => buildMarkdownRows(source, source, '')[0].current;
  assert.deepEqual(context(unclosed)?.codeListings?.[0].lines.map(line => [line.line, line.html]), [[2, '~~~'], [3, '']]);
  assert.deepEqual(context(closed)?.codeListings?.[0].lines.map(line => [line.line, line.html]), [[2, '~~~']]);
  assert.deepEqual(context('> ```\n>')?.codeListings?.[0].lines.map(line => [line.line, line.html]), [[2, '']]);
  assert.match(context(unclosed)?.html ?? '', />~~~<\/span>\n<span data-gmr-code-line="1:2"><\/span><\/code>/);
  assert.match(context(closed)?.html ?? '', />~~~<\/span>\n<\/code>/);
  assert.match(context(bare)?.html ?? '', />without final LF<\/span><\/code>/);
});

test('keeps multiline syntax spans balanced and stable across a source shift', () => {
  const source = '```python\nmessage = """first\n\nlast"""\n```\n';
  const shifted = buildMarkdownRows(source, `# Title\n\n${source}`, '@@ -0,0 +1,2 @@\n+# Title\n+\n');
  const last = shifted.at(-1);
  assert.equal(last?.kind, 'context');
  assert.deepEqual(last?.old?.codeListings?.[0].lines.map(line => [line.id, line.line]), [['1:1', 2], ['1:2', 3], ['1:3', 4]]);
  assert.deepEqual(last?.current?.codeListings?.[0].lines.map(line => [line.id, line.line]), [['1:1', 4], ['1:2', 5], ['1:3', 6]]);
  const lines = last?.current?.codeListings?.[0].lines ?? [];
  assert.match(lines[0].html, /<span class="hljs-string">.*first<\/span>$/);
  assert.equal(lines[1].html, '<span class="hljs-string"></span>');
  assert.match(lines[2].html, /^<span class="hljs-string">last.*<\/span>$/);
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

test('keeps unchanged media in context while pinning both previews to the correct fork and document path', () => {
  const instanceUrl = 'https://gitlab.test/tools';
  const baseSha = 'a'.repeat(40);
  const headSha = 'b'.repeat(40);
  const source = [
    '![A chart](./assets/chart%20one.png)', '', '![A recording](./play.webm)', '',
    '[Listen](../sound.wav)', '', '[Inline](../sound.wav) stays ordinary.', '',
    '![Root image](/docs/uploads/plot.webp)', '',
  ].join('\n');
  const rows = buildMarkdownRows(source, source, '', {
    old: { instanceUrl, projectUrl: `${instanceUrl}/group/docs`, projectId: 7, sha: baseSha, path: 'old/guide.md' },
    current: { instanceUrl, projectUrl: `${instanceUrl}/fork/docs`, projectId: 8, sha: headSha, path: 'new/guide.md' },
  });
  assert.ok(rows.every(row => row.kind === 'context'));
  assert.ok(rows[0].old?.html.includes(`data-gmr-media-src="${instanceUrl}/group/docs/-/raw/${baseSha}/old/assets/chart%20one.png"`));
  assert.ok(rows[0].current?.html.includes(`data-gmr-media-src="${instanceUrl}/fork/docs/-/raw/${headSha}/new/assets/chart%20one.png"`));
  assert.match(rows[1].current?.html ?? '', /<span[^>]+data-gmr-media="video"/);
  assert.match(rows[2].current?.html ?? '', /<a[^>]+data-gmr-media="audio"/);
  assert.ok(rows[2].current?.html.includes(`href="${instanceUrl}/fork/docs/-/blob/${headSha}/sound.wav"`));
  assert.doesNotMatch(rows[3].current?.html ?? '', /data-gmr-media/);
  assert.ok(rows[4].current?.html.includes(`data-gmr-media-src="${instanceUrl}/fork/docs/-/raw/${headSha}/docs/uploads/plot.webp"`));
});

test('limits GitLab uploads and pinned raw URLs to the selected local snapshot', () => {
  const instanceUrl = 'https://gitlab.test/tools';
  const projectUrl = `${instanceUrl}/group/docs`;
  const scope = { instanceUrl, projectUrl, projectId: 7, sha: 'a'.repeat(40), path: 'guide.md' };
  const secret = 'c'.repeat(32);
  const upload = `${instanceUrl}/-/project/7/uploads/${secret}/photo.png`;
  const legacy = `${projectUrl}/uploads/${secret}/photo.png`;
  const raw = `${projectUrl}/-/raw/${scope.sha}/image.png`;
  for (const url of [upload, legacy, raw]) assert.equal(isGitLabAssetUrl(new URL(url), scope), true);
  for (const url of [
    upload.replace('/7/', '/8/'), raw.replace('/tools/', '/'), raw.replace(scope.sha, 'b'.repeat(40)),
    `${raw}?redirect=1`, `${raw}#section`, raw.replace('image.png', '%2fimage.png'),
    raw.replace('image.png', '%25252fimage.png'), raw.replace('https://', 'https://actor@'),
    upload.replace('photo.png', 'nested/photo.png'),
  ]) assert.equal(isGitLabAssetUrl(new URL(url), scope), false, url);

  const text = `![Uploaded](/uploads/${secret}/photo.png)\n\n![Blob](${projectUrl}/-/blob/${scope.sha}/image.png)\n`;
  const [uploaded, blob] = buildMarkdownRows(text, text, '', { old: scope, current: scope });
  assert.ok(uploaded.current?.html.includes(`data-gmr-media-src="${upload}"`));
  assert.ok(uploaded.current?.html.includes(`data-gmr-media-fallback-src="${legacy}"`));
  assert.ok(blob.current?.html.includes(`data-gmr-media-src="${raw}"`));
});

test('marks only safe external media for an explicit opt-in and emits no active asset source', () => {
  const source = [
    '![&lt;safe&gt;](https://external.test/image.png?one=1&two=2)', '',
    '![Media](//external.test/example.mp4)', '', '[Audio](https://external.test/example.mp3)', '',
    '![Bad](https://account:secret@external.test/private.png)', '',
    '![SVG](https://external.test/image.svg)', '', '![HTTP](http://external.test/image.png)', '',
    '![Data](data:image/png;base64,AAAA)', '', '![Blob](blob:https://gitlab.test/abcd.png)', '',
    '<video src="https://external.test/ignored.mp4"></video>', '',
  ].join('\n');
  const rendered = buildMarkdownRows(source, source, '').map(row => row.current?.html).join('');
  assert.equal(rendered.match(/data-gmr-media-load="opt-in"/g)?.length, 3);
  assert.match(rendered, /data-gmr-media-src="https:\/\/external\.test\/image\.png\?one=1&amp;two=2"/);
  assert.match(rendered, /data-gmr-media-src="https:\/\/external\.test\/example\.mp4"/);
  assert.doesNotMatch(rendered, /<(?:img|audio|video)[\s>]|\ssrc="|account:secret/);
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
