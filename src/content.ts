import {
  isGitLabAssetUrl,
  loadMarkdownFile,
  loadMarkdownReview,
  loadNativeMarkdownReview,
  type LineAnchor,
  type MarkdownBlock,
  type MarkdownFile,
  type MarkdownReview,
  type MarkdownRow,
} from './diff';
import { highlightTextChange } from './inline-highlight';

type View = 'markdown' | 'raw';
type Side = LineAnchor['side'];
type Flavor = 'classic' | 'rapid';
type NativeFile = {
  flavor: Flavor;
  card: HTMLElement;
  grid: HTMLElement;
  oldPath?: string;
  newPath: string;
  split: boolean;
  refs?: Record<string, unknown>;
};
type NativeLine = {
  row: HTMLElement;
  cell: HTMLElement;
  link: HTMLElement;
  content: HTMLElement | null;
  side: Side;
  number: number;
  changed: boolean;
  comment: HTMLElement | null;
  thread: HTMLElement | null;
  expanded: boolean;
};
type NativeTarget = Pick<NativeLine, 'side' | 'number'>;
type Action = NativeTarget & { kind: 'comment' | 'thread'; text?: string };
type ProjectedDraft = { line: NativeLine; block: PreviewBlock };
type GutterSource = { side: Side; block: Pick<MarkdownBlock, 'startLine' | 'endLine' | 'anchors'> };
type SourceProjection = { element: HTMLElement; kind: 'item' | 'code' | 'table' | 'prose' | 'blank' };
type RangeBarriers = Record<Side, Map<number, 'fence' | 'table'>>;
type PreviewBlock = {
  cell: HTMLElement;
  row: HTMLElement;
  gutter: HTMLElement;
  controls: HTMLElement;
  rangeHandle: HTMLButtonElement;
  source: GutterSource;
  blocks: GutterSource[];
  projection?: SourceProjection;
  depth: number;
  hideWithoutActions: boolean;
  signature: string;
};
type Selection = {
  target: NativeTarget;
  block: PreviewBlock;
  action: Action['kind'];
  deadline: number;
  opened: boolean;
  range?: boolean;
  pendingRange?: boolean;
};
type Preview = {
  native: NativeFile;
  review: MarkdownReview;
  file: MarkdownFile;
  anchors: LineAnchor[];
  before: HTMLElement;
  after: HTMLElement;
  blocks: PreviewBlock[];
  rangeBarriers: RangeBarriers;
  gutterResize?: ResizeObserver;
  media?: { setVisible: (visible: boolean) => void; dispose: () => void };
  selected?: Selection;
  targetRow?: HTMLElement;
  visibleRows: HTMLElement[];
  rangeAnchor?: PreviewBlock;
  rangeStatus?: HTMLElement;
  rangeBusy: boolean;
};
type Page = {
  key: string;
  abort: AbortController;
  review?: Promise<MarkdownReview>;
  nativeReviews: Map<string, Promise<MarkdownReview>>;
  data: Map<MarkdownFile, Promise<MarkdownRow[]>>;
  files: Map<HTMLElement, Preview>;
};
type PendingScroll = { card: HTMLElement; top: number };
type ViewSetting = { row: HTMLElement; checkbox: HTMLInputElement };
type MediaKind = 'image' | 'video' | 'audio';
type MediaMarker = { marker: HTMLElement; side: Side };
type PreviewBuild = {
  blocks: PreviewBlock[];
  media: MediaMarker[];
  rangeBarriers: RangeBarriers;
  nativeLines: Map<string, NativeLine | null>;
};
type MediaResource = {
  kind: MediaKind;
  source: URL;
  fallback?: URL;
  authorized: boolean;
  label: string;
};
type MediaSlot = {
  resource: MediaResource;
  output: HTMLElement;
  caption: HTMLElement;
  frame?: HTMLElement;
  button?: HTMLButtonElement;
  status: HTMLElement;
  original?: HTMLAnchorElement;
  request?: AbortController;
  url?: string;
  active?: HTMLImageElement | HTMLMediaElement;
  imageCost?: number;
  failed: boolean;
};

const settingsKey = 'viewMode:' + location.origin;
const toggleMessage = 'gitlab-markdown-review:toggle';
const viewShortcutLabel = 'Ctrl+Shift+M';
const viewShortcut = 'Control+Shift+M';
const own = '[data-gmr-ui]';
const classicCards = '.diff-file.file-holder[data-path]';
const rapidCards = 'diff-file[data-file-data]';
const fileCards = classicCards + ', ' + rapidCards;
const classicGrid = '.diff-grid.diff-table.text-file';
const rapidGrid = 'table.rd-text-view-root';
const classicNoteRow = ':is([data-testid="notes-holder"], .diff-grid-comments, .diff-grid-drafts)';
const rapidNoteRow = 'tr[data-discussion-row="true"]';
const draftEditorSelector = 'textarea, [contenteditable="true"]';
const draftComposerSelector = '[data-note-form="true"], .js-discussion-note-form';
const newDiscussionComposer = 'form.diff-comment-form[data-line-code], .diff-comment-form.js-discussion-note-form, '
  + '.rd-diff-line-discussions-list > [data-focus-highlight] > [data-discussion-id] [data-note-form="true"]';
const existingDiscussionEditor = '[data-testid="discussion-content"], [data-testid="reply-wrapper"], .js-discussion-container';
const storageKeys = ['enabledOrigins', settingsKey];
const state = globalThis as typeof globalThis & { gitlabMarkdownReviewInstalled?: boolean };
const nonEditableInputTypes = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

function isChanges(url: URL) {
  return /\/-\/merge_requests\/\d+\/diffs\/?$/.test(url.pathname);
}

function isEditable(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled;
  return target instanceof HTMLInputElement && !target.readOnly && !target.disabled && !nonEditableInputTypes.has(target.type);
}

function pageKey(url: URL) {
  const params = new URLSearchParams(url.search);
  for (const key of ['file', 'file_path', 'old_path', 'new_path', 'line']) params.delete(key);
  params.sort();
  return url.pathname + '?' + params.toString();
}

function relativeUrlRoot(url: URL) {
  const projectPath = document.querySelector<HTMLElement>('.merge-request[data-project-path]')?.dataset.projectPath;
  if (!projectPath) return '';
  const project = projectPath.split('/');
  const path = url.pathname.split('/-/merge_requests/')[0].slice(1).split('/');
  const prefixLength = path.length - project.length;
  if (prefixLength <= 0) return '';
  try {
    return project.every((part, index) => decodeURIComponent(path[prefixLength + index]) === part)
      ? '/' + path.slice(0, prefixLength).join('/')
      : '';
  } catch {
    return '';
  }
}

function element(tag: string, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function uiElement(tag: string, className: string) {
  const node = element(tag, className);
  node.dataset.gmrUi = '';
  return node;
}

function button(label: string, className: string) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.className = className;
  return node;
}

function discussionIcon() {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('width', '13');
  icon.setAttribute('height', '13');
  icon.setAttribute('aria-hidden', 'true');
  const outline = document.createElementNS(namespace, 'path');
  outline.setAttribute('d', 'M3 3.5h10v7H8l-3.5 2.5v-2.5H3z');
  outline.setAttribute('fill', 'none');
  outline.setAttribute('stroke', 'currentColor');
  outline.setAttribute('stroke-linejoin', 'round');
  icon.append(outline);
  return icon;
}

function readFileData(card: HTMLElement): Record<string, unknown> | null {
  try {
    const data: unknown = JSON.parse(card.dataset.fileData ?? '');
    return data !== null && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function markdownCard(card: HTMLElement) {
  const data = card.matches(rapidCards) ? readFileData(card) : null;
  const path = data?.new_path || data?.old_path || card.dataset.path;
  return typeof path === 'string' && /\.md$/i.test(path);
}

function fileFromCard(card: HTMLElement): NativeFile | null {
  if (card.matches(rapidCards)) {
    const data = readFileData(card);
    const details = card.querySelector<HTMLDetailsElement>('details[data-file-body][open]');
    const grid = details?.querySelector<HTMLElement>('.rd-diff-file-body ' + rapidGrid);
    if (!grid || !data || typeof data.old_path !== 'string' || typeof data.new_path !== 'string') {
      return null;
    }
    const split = data.viewer === 'text_parallel';
    if (!split && data.viewer !== 'text_inline') return null;
    if (!data.diff_refs || typeof data.diff_refs !== 'object') return null;
    return {
      flavor: 'rapid',
      card,
      grid,
      oldPath: data.old_path,
      newPath: data.new_path,
      split,
      refs: data.diff_refs as Record<string, unknown>,
    };
  }
  const grid = card.querySelector<HTMLElement>('[data-testid="content-area"] ' + classicGrid);
  if (!grid || !card.dataset.path) return null;
  return {
    flavor: 'classic',
    card,
    grid,
    newPath: card.dataset.path,
    split: !grid.classList.contains('inline-diff-view'),
  };
}

function rapidVersionMatches(file: NativeFile, review: MarkdownReview) {
  return file.refs?.base_sha === review.baseSha
    && file.refs?.start_sha === review.startSha
    && file.refs?.head_sha === review.headSha;
}

function refsKey(refs: Record<string, unknown> | undefined) {
  return JSON.stringify([refs?.base_sha, refs?.start_sha, refs?.head_sha]);
}

function fileMatches(file: NativeFile, data: MarkdownFile, review: MarkdownReview) {
  if (data.newPath !== file.newPath) return false;
  return file.flavor === 'classic'
    || (file.oldPath === data.oldPath && rapidVersionMatches(file, review));
}

function available(control: HTMLElement) {
  return !control.hasAttribute('disabled') && control.getAttribute('aria-disabled') !== 'true';
}

function lineKey(side: Side, number: number) {
  return side + ':' + number;
}

function positiveLine(value: string | undefined) {
  if (!value || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function legacyLine(row: HTMLElement, file: NativeFile, side: Side): NativeLine | null {
  const direction = file.split && side === 'new' ? 'right' : 'left';
  const cell = row.querySelector<HTMLElement>('[data-testid="' + direction + '-side"]');
  if (!cell) return null;
  const lineNumbers = cell.querySelectorAll<HTMLElement>('.diff-line-num');
  const index = !file.split && side === 'new' ? 1 : 0;
  const link = lineNumbers[index]?.querySelector<HTMLElement>('a[data-linenumber]');
  if (!link || !cell.id) return null;
  const number = positiveLine(link.dataset.linenumber);
  if (!number) return null;
  const content = cell.querySelector<HTMLElement>('[data-testid="' + direction + '-content"]');
  if (!content) return null;
  const changed = content.classList.contains(side);
  if (changed && cell.dataset.interopLine !== undefined &&
      (cell.dataset.interopType !== side || positiveLine(cell.dataset.interopLine) !== number)) {
    return null;
  }
  const comment = changed
    ? cell.querySelector<HTMLElement>('[data-testid="' + direction + '-comment-button"]')
    : null;
  const threadContainer = cell.querySelector<HTMLElement>('[data-testid="' + direction + '-discussions"]');
  const collapse = threadContainer?.querySelector<HTMLElement>('button.diff-notes-collapse');
  const avatar = threadContainer?.querySelector<HTMLElement>('.js-diff-comment-avatar');
  return {
    row,
    cell,
    link,
    number,
    side,
    content,
    changed,
    comment: comment && available(comment) ? comment : null,
    thread: collapse ?? avatar ?? null,
    expanded: Boolean(collapse),
  };
}

function adjacentDiscussion(file: NativeFile, row: HTMLElement) {
  const next = row.nextElementSibling;
  if (!(next instanceof HTMLElement)) return null;
  if (file.flavor === 'rapid') {
    return next.matches('[data-discussion-row="true"]') ? next : null;
  }
  return next.matches('[data-testid="notes-holder"], .diff-grid-drafts') ? next : null;
}

function rapidLine(row: HTMLElement, file: NativeFile, side: Side): NativeLine | null {
  const cell = row.querySelector<HTMLElement>('td.rd-line-number[data-position="' + side + '"]');
  const link = cell?.querySelector<HTMLElement>('a[data-line-number]');
  const number = positiveLine(link?.dataset.lineNumber);
  if (!number || !cell || !link || !row.id || cell.dataset.change === 'meta') return null;
  const changed = cell.dataset.change === (side === 'old' ? 'removed' : 'added');
  const contentCell = file.split ? cell.nextElementSibling : row.querySelector('.rd-line-content');
  const content = contentCell?.querySelector<HTMLElement>('.rd-line-text') ?? null;
  if (!content) return null;
  const discussion = adjacentDiscussion(file, row);
  const position = file.split && side === 'new' ? 1 : 0;
  const thread = discussion?.children[position]?.querySelector<HTMLElement>('[data-gutter-toggle] button');
  const toggle = file.card.closest('[data-rapid-diffs]')?.querySelector<HTMLElement>('[data-new-discussion-toggle]');
  return {
    row,
    cell,
    link,
    side,
    number,
    changed,
    content,
    comment: changed && !thread && toggle && available(toggle) ? toggle : null,
    thread: thread ?? null,
    expanded: thread?.matches('[data-testid="collapse-toggle"]') ?? false,
  };
}

function nativeLines(file: NativeFile) {
  const lines = new Map<string, NativeLine | null>();
  const rowSelector = file.flavor === 'rapid' ? 'tr[data-hunk-lines]' : '.diff-grid-row.diff-tr.line_holder';
  const readLine = file.flavor === 'rapid' ? rapidLine : legacyLine;
  for (const row of file.grid.querySelectorAll<HTMLElement>(rowSelector)) {
    for (const side of ['old', 'new'] as const) {
      const match = readLine(row, file, side);
      if (!match) continue;
      const key = lineKey(side, match.number);
      lines.set(key, lines.has(key) ? null : match);
    }
  }
  return lines;
}

function exactChange(line: NativeLine | null | undefined, text: string) {
  const rendered = line?.content?.textContent?.replace(/\r?\n$/, '');
  return line?.changed === true && rendered === text;
}

function getAnchors(data: MarkdownRow[]) {
  const anchors: LineAnchor[] = [];
  for (const pair of data) {
    anchors.push(...(pair.old?.anchors ?? []), ...(pair.current?.anchors ?? []));
  }
  return anchors;
}

function getRangeBarriers(data: MarkdownRow[]): RangeBarriers {
  const result: RangeBarriers = { old: new Map(), new: new Map() };
  for (const pair of data) {
    for (const [side, block] of [['old', pair.old], ['new', pair.current]] as const) {
      for (const line of block?.sourceRowBarriers ?? []) result[side].set(line, 'table');
      for (const listing of block?.codeListings ?? []) {
        const body = new Set(listing.lines.map(({ line }) => line));
        for (let line = listing.startLine; line <= listing.endLine; line++) {
          if (!body.has(line)) result[side].set(line, 'fence');
        }
      }
    }
  }
  return result;
}

function nativeChangesMatch(lines: Map<string, NativeLine | null>, anchors: LineAnchor[]) {
  if (!anchors.every((anchor) => exactChange(lines.get(lineKey(anchor.side, anchor.line)), anchor.text))) {
    return false;
  }
  const changedRows = [...lines.values()].filter((line) => line?.changed).length;
  return changedRows === anchors.length;
}

function commentActions(block: PreviewBlock, lines: Map<string, NativeLine | null>) {
  const actions: Action[] = [];
  for (const { block: markdownBlock } of block.blocks) {
    for (const anchor of markdownBlock.anchors) {
      const native = lines.get(lineKey(anchor.side, anchor.line));
      if (native?.comment && exactChange(native, anchor.text)) {
        actions.push({ kind: 'comment', side: anchor.side, number: anchor.line, text: anchor.text });
      }
    }
  }
  return actions;
}

function gutterForLine(blocks: PreviewBlock[], native: NativeTarget) {
  let owner: PreviewBlock | undefined;
  for (const candidate of blocks) {
    if (owner && candidate.depth <= owner.depth) continue;
    if (candidate.blocks.some(({ side, block }) =>
      native.side === side && native.number >= block.startLine && native.number <= block.endLine)) {
      owner = candidate;
    }
  }
  return owner;
}

function threadActions(preview: Preview, lines: Map<string, NativeLine | null>) {
  const seen = new Set<HTMLElement>();
  const actions = new Map<PreviewBlock, Action[]>();
  for (const native of lines.values()) {
    if (!native?.thread || seen.has(native.thread) || preview.rangeBarriers[native.side].has(native.number)) continue;
    const owner = gutterForLine(preview.blocks, native);
    if (!owner) continue;
    seen.add(native.thread);
    const pending = actions.get(owner) ?? [];
    pending.push({ kind: 'thread', side: native.side, number: native.number, text: native.content?.textContent ?? undefined });
    actions.set(owner, pending);
  }
  return actions;
}

function selectActions(actions: Action[], trigger: HTMLButtonElement, run: (action: Action) => void) {
  const opened = trigger.parentElement?.querySelector('[data-gmr-choices]');
  if (opened) {
    opened.remove();
    trigger.setAttribute('aria-expanded', 'false');
    return;
  }
  if (actions.length === 1) {
    run(actions[0]);
    return;
  }

  const menu = element('div', 'gmr-choices gl-bg-default gl-rounded-base gl-shadow-md');
  menu.dataset.gmrChoices = '';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', actions[0]?.kind === 'thread' ? 'Choose a discussion' : 'Choose a changed line');
  trigger.setAttribute('aria-expanded', 'true');
  const close = () => {
    menu.remove();
    trigger.setAttribute('aria-expanded', 'false');
  };
  for (const action of actions) {
    const side = action.side === 'old' ? 'Old' : 'New';
    const option = button(side + ' ' + action.number, 'gmr-line gl-button btn btn-default btn-md');
    option.dataset.gmrLine = String(action.number);
    option.dataset.gmrSide = action.side;
    if (action.text) {
      const text = element('code');
      text.textContent = action.text;
      option.append(text);
    }
    option.addEventListener('click', () => {
      close();
      run(action);
    });
    menu.append(option);
  }
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    close();
    trigger.focus();
  });
  menu.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget) && event.relatedTarget !== trigger) {
      close();
    }
  });
  trigger.after(menu);
  menu.querySelector('button')?.focus();
}

function mountGutter(
  row: HTMLElement,
  cell: HTMLElement,
  source: GutterSource,
  alternate?: GutterSource,
  endLine = source.block.endLine,
): PreviewBlock {
  const { side, block: { startLine } } = source;
  const gutter = element('div', 'gmr-gutter');
  const rangeHandle = button(startLine === endLine ? String(startLine) : startLine + '–' + endLine, 'gmr-range-handle');
  rangeHandle.dataset.gmrRange = startLine === endLine ? String(startLine) : startLine + '-' + endLine;
  rangeHandle.dataset.gmrSide = side;
  rangeHandle.setAttribute('aria-label', (side === 'old' ? 'Old' : 'New') + (
    startLine === endLine ? ' source line ' + startLine : ' source lines ' + startLine + ' to ' + endLine
  ));
  rangeHandle.setAttribute('aria-pressed', 'false');
  rangeHandle.title = 'Drag to select a range, or click then Shift+click another line';
  const controls = element('div', 'gmr-block-actions');
  gutter.append(controls, rangeHandle);
  cell.append(gutter);
  const handleSource = endLine === source.block.endLine ? source : { side, block: { ...source.block, endLine } };
  return {
    cell, row, gutter, controls, rangeHandle, source: handleSource, blocks: alternate ? [source, alternate] : [source],
    depth: -1, hideWithoutActions: false, signature: '',
  };
}

function trackProjectedHover(contents: HTMLElement, blocks: PreviewBlock[], fallback?: PreviewBlock) {
  if (!blocks.length) return;
  const gutters = new Map(blocks.map(({ projection, gutter }) => [projection?.element, gutter]));
  let hovered: HTMLElement | undefined;

  function show(next?: HTMLElement) {
    if (hovered === next) return;
    hovered?.classList.remove('gmr-source-hovered');
    hovered = next;
    hovered?.classList.add('gmr-source-hovered');
  }

  contents.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>('[data-gmr-code-line], [data-gmr-source-row], [data-gmr-residual-line]');
    const insideListing = event.target.closest('pre[data-gmr-code-listing], table');
    const source = row ?? (!insideListing ? event.target.closest<HTMLLIElement>('li[data-gmr-list-item]') : null);
    show(gutters.get(source ?? undefined) ?? (!insideListing && !row ? fallback?.gutter : undefined));
  });
  contents.addEventListener('pointerleave', () => show());
}

function lineSource(side: Side, { line, anchor }: { line: number; anchor?: LineAnchor }): GutterSource {
  return { side, block: { startLine: line, endLine: line, anchors: anchor ? [anchor] : [] } };
}

function projectionDepth(source: HTMLElement, itemDepths: Map<string, number>) {
  const itemId = source.closest<HTMLLIElement>('li[data-gmr-list-item]')?.dataset.gmrListItem;
  return (itemDepths.get(itemId ?? '') ?? -1) + 1;
}

function mountSourceRows(
  row: HTMLElement,
  cell: HTMLElement,
  contents: HTMLElement,
  block: MarkdownBlock,
  side: Side,
  itemDepths: Map<string, number>,
  other?: MarkdownBlock | null,
) {
  const gutters: PreviewBlock[] = [];
  if (!block.sourceRows?.length) return gutters;
  const elements = new Map([...contents.querySelectorAll<HTMLElement>('[data-gmr-source-row]')]
    .map((source) => [source.dataset.gmrSourceRow, source]));
  const alternate = new Map(other?.sourceRows?.map((source) => [source.id, source]));

  for (const source of block.sourceRows) {
    const node = elements.get(source.id);
    if (!node) continue;
    const old = alternate.get(source.id);
    const gutter = mountGutter(row, cell, lineSource(side, source),
      old?.kind === source.kind ? lineSource('old', old) : undefined);
    node.dataset.gmrSourceLine = String(source.line);
    node.dataset.gmrSourceKind = source.kind;
    gutter.gutter.dataset.gmrSourceGutter = String(source.line);
    gutter.gutter.dataset.gmrSourceKind = source.kind;
    gutter.gutter.classList.add('gmr-row-gutter');
    if (source.anchor) gutter.gutter.classList.add('gmr-row-changed');
    gutter.projection = { element: node, kind: source.kind };
    gutter.depth = projectionDepth(node, itemDepths);
    gutters.push(gutter);
  }
  return gutters;
}

function mountCodeGutters(
  row: HTMLElement,
  cell: HTMLElement,
  contents: HTMLElement,
  block: MarkdownBlock,
  side: Side,
  itemDepths: Map<string, number>,
  other?: MarkdownBlock | null,
) {
  const gutters: PreviewBlock[] = [];
  if (!block.codeListings?.length) return gutters;
  const listings = new Map([...contents.querySelectorAll<HTMLElement>('pre[data-gmr-code-listing]')]
    .map((listing) => [listing.dataset.gmrCodeListing, listing]));
  const alternate = new Map(other?.codeListings?.map((listing) => [listing.id, listing]));

  for (const listing of block.codeListings) {
    const pre = listings.get(listing.id);
    if (!pre) continue;
    const lines = new Map([...pre.querySelectorAll<HTMLElement>('[data-gmr-code-line]')]
      .map((line) => [line.dataset.gmrCodeLine, line]));
    const alternateListing = alternate.get(listing.id);
    const paired = alternateListing?.lines.length === listing.lines.length
      ? new Map(alternateListing.lines.map((line) => [line.id, line]))
      : undefined;
    const depth = projectionDepth(pre, itemDepths);
    for (const line of listing.lines) {
      const codeLine = lines.get(line.id);
      if (!codeLine) continue;
      const oldLine = paired?.get(line.id);
      const gutter = mountGutter(row, cell, lineSource(side, line), oldLine ? lineSource('old', oldLine) : undefined);
      gutter.projection = { element: codeLine, kind: 'code' };
      gutter.depth = depth;
      codeLine.dataset.gmrCodeSourceLine = String(line.line);
      gutter.gutter.dataset.gmrCodeGutter = String(line.line);
      gutter.gutter.classList.add('gmr-code-gutter');
      if (line.anchor) gutter.gutter.classList.add('gmr-code-changed');
      gutters.push(gutter);
    }
  }
  return gutters;
}

function setRangeExtent(gutter: PreviewBlock, rangeAvailable: boolean) {
  if (rangeAvailable) return;
  gutter.rangeHandle.hidden = true;
  gutter.rangeHandle.removeAttribute('data-gmr-range');
  gutter.hideWithoutActions = true;
  gutter.gutter.hidden = true;
}

function recordCoverage(covered: Record<Side, Set<number>>, gutter: PreviewBlock) {
  for (const { side, block } of gutter.blocks) {
    for (let line = block.startLine; line <= block.endLine; line++) covered[side].add(line);
  }
}

function blankPlacement(contents: HTMLElement, before?: HTMLElement, after?: HTMLElement) {
  if (!before) {
    const first = contents.firstChild;
    return (blank: HTMLElement) => contents.insertBefore(blank, first);
  }
  if (!after) return (blank: HTMLElement) => contents.append(blank);
  for (let left: HTMLElement | null = before; left && left !== contents; left = left.parentElement) {
    const right = left.nextElementSibling;
    if (!right?.contains(after)) continue;
    if (left instanceof HTMLLIElement && right instanceof HTMLLIElement) {
      return (blank: HTMLElement) => left.append(blank);
    }
    if (left.parentElement === contents || left.parentElement?.matches('li, blockquote')) {
      return (blank: HTMLElement) => right.before(blank);
    }
  }
  return undefined;
}

function mountUnpositionedActions(
  row: HTMLElement,
  cell: HTMLElement,
  source: GutterSource,
  alternate: GutterSource | undefined,
  covered: Record<Side, Set<number>>,
  barriers: RangeBarriers,
) {
  const remaining: GutterSource[] = [];
  for (const { side, block } of alternate ? [source, alternate] : [source]) {
    const anchors = new Map(block.anchors.map((anchor) => [anchor.line, anchor]));
    for (let line = block.startLine; line <= block.endLine; line++) {
      if (!covered[side].has(line) && !barriers[side].has(line)) {
        remaining.push(lineSource(side, { line, anchor: anchors.get(line) }));
      }
    }
  }
  if (!remaining.length) return undefined;
  const gutter = mountGutter(row, cell, remaining[0]);
  gutter.blocks = remaining;
  gutter.gutter.dataset.gmrUnpositionedActions = '';
  gutter.gutter.classList.add('gmr-unpositioned-actions');
  setRangeExtent(gutter, false);
  return gutter;
}

function mountResidualBlankGutters(
  row: HTMLElement,
  cell: HTMLElement,
  contents: HTMLElement,
  source: GutterSource,
  alternate: GutterSource | undefined,
  projected: PreviewBlock[],
  covered: Record<Side, Set<number>>,
  build: PreviewBuild,
) {
  const gutters: PreviewBlock[] = [];
  const { nativeLines, rangeBarriers } = build;
  const { side, block } = source;

  function nativeBlank({ side, block }: GutterSource, number: number) {
    if (number < block.startLine || number > block.endLine || covered[side].has(number)
      || rangeBarriers[side].has(number)) return undefined;
    const native = nativeLines.get(lineKey(side, number));
    const text = native?.content?.textContent?.replace(/\r?\n$/, '');
    return typeof text === 'string' && /^[ \t]*$/.test(text) ? native ?? undefined : undefined;
  }

  const oldByRow = new Map<HTMLElement, NativeLine>();
  if (alternate) {
    for (let number = alternate.block.startLine; number <= alternate.block.endLine; number++) {
      const native = nativeBlank(alternate, number);
      // A Unified context line uses the same native diff row for both sides.
      if (native) oldByRow.set(native.row, native);
    }
  }
  const anchors = new Map(block.anchors.map((anchor) => [anchor.line, anchor]));
  for (let index = 0; index <= projected.length; index++) {
    const before = projected[index - 1];
    const after = projected[index];
    const start = before ? before.source.block.endLine + 1 : block.startLine;
    const end = after ? after.source.block.startLine - 1 : block.endLine;
    if (start > end) continue;
    const natives: NativeLine[] = [];
    for (let number = start; number <= end; number++) {
      const native = nativeBlank(source, number);
      if (!native) break;
      natives.push(native);
    }
    // Place only gaps with fully verified whitespace and a definite
    // rendered position. Other source lines retain the native Raw view.
    if (natives.length !== end - start + 1) continue;
    const place = blankPlacement(contents, before?.projection?.element, after?.projection?.element);
    if (!place) continue;
    for (const native of natives) {
      const spacer = element('span', 'gmr-residual-blank');
      spacer.dataset.gmrResidualLine = String(native.number);
      spacer.setAttribute('aria-hidden', 'true');
      spacer.hidden = true;
      place(spacer);
      const old = oldByRow.get(native.row);
      const gutter = mountGutter(row, cell, lineSource(side, { line: native.number, anchor: anchors.get(native.number) }),
        old ? lineSource('old', { line: old.number }) : undefined);
      gutter.projection = { element: spacer, kind: 'blank' };
      gutter.gutter.dataset.gmrResidualGutter = String(native.number);
      gutter.gutter.classList.add('gmr-row-gutter');
      if (anchors.has(native.number)) gutter.gutter.classList.add('gmr-row-changed');
      gutter.hideWithoutActions = true;
      gutter.gutter.hidden = true;
      gutters.push(gutter);
    }
  }
  return gutters;
}

function mountBlock(
  row: HTMLElement,
  build: PreviewBuild,
  markdownBlock: MarkdownBlock | null,
  side: Side,
  changed: boolean,
  other?: MarkdownBlock | null,
) {
  const { blocks, media, rangeBarriers } = build;
  const cell = element('div', 'gmr-cell');
  row.append(cell);
  if (!markdownBlock) {
    cell.classList.add('gmr-cell-empty');
    return;
  }
  if (changed) cell.classList.add(side === 'old' ? 'gmr-removed' : 'gmr-added');
  const source = { side, block: markdownBlock };
  const alternate = other ? { side: 'old' as const, block: other } : undefined;
  if (markdownBlock.blank) {
    cell.classList.add('gmr-blank');
    const spacer = element('div', 'gmr-markdown md gmr-blank-line');
    spacer.setAttribute('aria-hidden', 'true');
    if (changed) spacer.classList.add('gmr-full-line-change');
    cell.append(spacer);
    blocks.push(mountGutter(row, cell, source, alternate));
    return;
  }

  const contents = element('div', 'gmr-markdown md');
  // The diff module returns safe Markdown and inert media markers.
  contents.innerHTML = markdownBlock.html;
  if (changed) highlightFullLines(contents, markdownBlock);
  for (const marker of contents.querySelectorAll<HTMLElement>('[data-gmr-media][data-gmr-media-src]')) {
    media.push({ marker, side });
  }
  cell.append(contents);

  const listItems = markdownBlock.listItems ?? [];
  const listElements = new Map(
    [...contents.querySelectorAll<HTMLLIElement>('li[data-gmr-list-item]')]
      .map((item) => [item.dataset.gmrListItem, item]),
  );
  const alternateItems = other?.listItems ?? [];
  const aligned = listItems.length === alternateItems.length
    && listItems.every((item, index) => item.depth === alternateItems[index].depth);
  const covered = { old: new Set<number>(), new: new Set<number>() };
  const itemGutters: PreviewBlock[] = [];
  const itemDepths = new Map(listItems.map((item) => [item.id, item.depth]));
  const codeGutters = mountCodeGutters(row, cell, contents, markdownBlock, side, itemDepths, other);
  const rowGutters = mountSourceRows(row, cell, contents, markdownBlock, side, itemDepths, other);
  const lineGutters = [...codeGutters, ...rowGutters];
  for (const gutter of lineGutters) recordCoverage(covered, gutter);
  const residual = ({ side, block }: GutterSource, endLine = block.endLine): GutterSource => ({
    side,
    block: { ...block, endLine, anchors: block.anchors.filter((anchor) => anchor.line <= endLine
      && !covered[side].has(anchor.line) && !rangeBarriers[side].has(anchor.line)) },
  });
  const projectedStarts = { old: new Set<number>(), new: new Set<number>() };
  for (const listing of markdownBlock.codeListings ?? []) projectedStarts[side].add(listing.startLine);
  for (const listing of other?.codeListings ?? []) projectedStarts.old.add(listing.startLine);
  const itemStarts = { old: new Set<number>(), new: new Set<number>() };
  for (const item of listItems) itemStarts[side].add(item.startLine);
  for (const item of alternateItems) itemStarts.old.add(item.startLine);
  const beforeProjection = (side: Side, start: number, end: number, item = false) => {
    for (let line = start; line <= end; line++) {
      if (covered[side].has(line) || projectedStarts[side].has(line)
        || rangeBarriers[side].has(line) || (item && line > start && itemStarts[side].has(line))) return line - 1;
    }
    return end;
  };

  for (const [index, item] of listItems.entries()) {
    const itemElement = listElements.get(item.id);
    if (!itemElement) continue;
    const ownEnd = beforeProjection(side, item.startLine, item.ownEndLine, true);
    // Its first line already has a projected gutter at the same position.
    if (ownEnd < item.startLine) continue;
    const oldItem = aligned ? alternateItems[index] : undefined;
    const oldEnd = oldItem ? beforeProjection('old', oldItem.startLine, oldItem.ownEndLine, true) : undefined;
    const itemAlternate = oldItem && oldEnd !== undefined && oldEnd >= oldItem.startLine
      ? residual({ side: 'old', block: oldItem }, oldEnd)
      : undefined;
    const itemSource = residual({ side, block: item }, ownEnd);
    const gutter = mountGutter(row, cell, itemSource, itemAlternate);
    gutter.gutter.classList.add('gmr-item-gutter');
    if (itemSource.block.anchors.length) gutter.gutter.classList.add('gmr-item-changed');
    gutter.gutter.dataset.gmrItemGutter = item.id;
    gutter.projection = { element: itemElement, kind: 'item' };
    gutter.depth = item.depth;
    itemGutters.push(gutter);
    recordCoverage(covered, gutter);
  }

  const projected = [...itemGutters, ...lineGutters];
  if (itemGutters.length) cell.classList.add('gmr-list-cell');
  if (markdownBlock.codeListings?.length) cell.classList.add('gmr-code-cell');
  if (rowGutters.length) cell.classList.add('gmr-source-cell');
  projected.sort((a, b) => a.source.block.startLine - b.source.block.startLine);
  if (projected.length) {
    const blanks = mountResidualBlankGutters(row, cell, contents, source, alternate, projected, covered, build);
    for (const gutter of blanks) recordCoverage(covered, gutter);
    projected.push(...blanks);
    projected.sort((a, b) => a.source.block.startLine - b.source.block.startLine);
    for (const block of projected) cell.append(block.gutter);
    const fallback = mountUnpositionedActions(row, cell, source, alternate, covered, rangeBarriers);
    trackProjectedHover(contents, projected, fallback);
    blocks.push(...projected);
    if (fallback) blocks.push(fallback);
    return;
  }

  const blockEnd = beforeProjection(side, markdownBlock.startLine, markdownBlock.endLine);
  const primary = mountGutter(row, cell, residual(source), alternate ? residual(alternate) : undefined,
    Math.max(markdownBlock.startLine, blockEnd));
  setRangeExtent(primary, blockEnd >= markdownBlock.startLine);
  cell.insertBefore(primary.gutter, contents);
  blocks.push(primary);
}

function observeProjectedGutters(blocks: PreviewBlock[]) {
  const items = blocks.flatMap(({ cell, gutter, projection }) => {
    return projection ? [{ cell, target: gutter, source: projection.element, fullHeight: projection.kind !== 'item' }] : [];
  });
  const cells = new Set(blocks.map(block => block.cell));
  for (const cell of cells) {
    for (const source of cell.querySelectorAll<HTMLElement>('.gmr-full-line-change:not(td, th)')) {
      const target = element('div', 'gmr-full-line-background');
      target.setAttribute('aria-hidden', 'true');
      cell.prepend(target);
      items.push({ cell, target, source, fullHeight: true });
    }
  }
  if (!items.length) return undefined;
  const align = () => {
    const cellTops = new Map<HTMLElement, number>();
    const positions = items.flatMap(({ cell, target, source, fullHeight }) => {
      if (!source.getClientRects().length) return [];
      let cellTop = cellTops.get(cell);
      if (cellTop === undefined) {
        cellTop = cell.getBoundingClientRect().top + cell.clientTop;
        cellTops.set(cell, cellTop);
      }
      const { top, height } = source.getBoundingClientRect();
      return [{ target, top: top - cellTop, height: fullHeight ? height : null }];
    });
    for (const { target, top, height } of positions) {
      target.style.top = top + 'px';
      if (height !== null) target.style.height = height + 'px';
    }
  };
  const observer = new ResizeObserver(align);
  for (const cell of new Set(items.map((item) => item.cell))) observer.observe(cell);
  for (const { source } of items) observer.observe(source);
  align();
  return observer;
}

function mediaUrl(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {
    // Keep an invalid media marker as its original text.
  }
  return undefined;
}

function mediaResource({ marker, side }: MediaMarker, review: MarkdownReview): MediaResource | null {
  const { gmrMedia: kind, gmrMediaSrc, gmrMediaLoad, gmrMediaAlt, gmrMediaFallbackSrc } = marker.dataset;
  const source = mediaUrl(gmrMediaSrc);
  if (!source || (kind !== 'image' && kind !== 'audio' && kind !== 'video')) return null;

  const instanceUrl = review.apiRoot.slice(0, -'/api/v4'.length);
  const sha = side === 'old' ? review.baseSha : review.headSha;
  const scopes = [{ instanceUrl, projectUrl: review.targetProjectUrl, projectId: review.targetProjectId, sha }];
  if (side === 'new' && review.sourceProjectId) {
    scopes.push({ instanceUrl, projectUrl: review.sourceProjectUrl, projectId: review.sourceProjectId, sha });
  }
  const authorized = gmrMediaLoad === 'same-origin';
  const allowed = (url: URL) => url.origin === location.origin && scopes.some((scope) => isGitLabAssetUrl(url, scope));
  if (authorized ? !allowed(source) : gmrMediaLoad !== 'opt-in' || source.origin === location.origin) return null;
  const fallback = authorized ? mediaUrl(gmrMediaFallbackSrc) : undefined;
  return {
    kind, source, authorized, fallback: fallback && allowed(fallback) ? fallback : undefined,
    label: gmrMediaAlt || marker.textContent?.trim() || kind,
  };
}

const mediaTypes: Record<MediaKind, ReadonlySet<string>> = {
  image: new Set(['image/apng', 'image/avif', 'image/bmp', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']),
  video: new Set(['video/mp4', 'video/ogg', 'video/webm', 'video/x-m4v']),
  audio: new Set([
    'application/ogg', 'audio/aac', 'audio/flac', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/opus',
    'audio/vnd.wave', 'audio/wav', 'audio/wave', 'audio/webm', 'audio/x-flac', 'audio/x-m4a', 'audio/x-wav',
  ]),
};
const mediaLimits = { image: 16 * 1024 * 1024, video: 64 * 1024 * 1024, audio: 64 * 1024 * 1024 };
const inlineImageBudget = 128 * 1024 * 1024;
let inlineImageBytes = 0;

function createMediaQueue() {
  const waiting: { signal: AbortSignal; run: () => Promise<void> }[] = [];
  let running = 0;
  function drain() {
    while (running < 4 && waiting.length) {
      const task = waiting.shift();
      if (!task || task.signal.aborted) continue;
      running++;
      void task.run().finally(() => {
        running--;
        drain();
      });
    }
  }
  return (signal: AbortSignal, run: () => Promise<void>) => {
    waiting.push({ signal, run });
    drain();
  };
}
const queueMedia = createMediaQueue();

async function fetchMedia(resource: MediaResource, signal: AbortSignal) {
  const init: RequestInit = {
    mode: resource.authorized ? 'same-origin' : 'cors',
    credentials: resource.authorized ? 'same-origin' : 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal,
  };
  let response = await fetch(resource.source, init);
  if (response.status === 404 && resource.fallback) {
    await response.body?.cancel();
    response = await fetch(resource.fallback, init);
  }
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
  const limit = mediaLimits[resource.kind];
  if (!response.ok || !response.body || !mediaTypes[resource.kind].has(type)
      || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Unsupported or unavailable media.');
  }
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('Media is too large to preview.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) throw new Error('Empty media response.');
  return new Blob(chunks, { type });
}

function mountMediaSlot(marker: HTMLElement, resource: MediaResource): MediaSlot {
  const output = element('span', 'gmr-media-output');
  output.dataset.gmrMediaSlot = resource.kind;
  const caption = element('span', 'gmr-media-caption');
  caption.textContent = resource.label;
  output.append(caption);
  const frame = resource.kind === 'image' && resource.authorized ? element('span', 'gmr-media-frame') : undefined;
  if (frame) {
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    output.prepend(frame);
  }

  const controls = element('span', 'gmr-media-controls');
  const buttonLabel = 'Load ' + resource.kind + (resource.authorized ? '' : ' from ' + resource.source.host);
  const load = resource.kind !== 'image' || !resource.authorized
    ? button(buttonLabel, 'gmr-media-load gl-button btn btn-default btn-sm')
    : undefined;
  if (load) {
    load.dataset.gmrLoadMedia = '';
    controls.append(load);
  }
  const status = element('span', 'gmr-media-status');
  status.dataset.gmrMediaStatus = '';
  status.setAttribute('role', 'status');
  const authorLink = marker instanceof HTMLAnchorElement ? marker : undefined;
  const original = authorLink ? undefined : document.createElement('a');
  controls.append(status);
  if (original) {
    original.textContent = 'Open original';
    original.target = '_blank';
    original.rel = 'noopener noreferrer';
    original.referrerPolicy = 'no-referrer';
    original.href = resource.source.href;
    original.hidden = true;
    controls.append(original);
  }

  const containingLink = marker.parentElement?.closest('a');
  if (authorLink) {
    authorLink.referrerPolicy = 'no-referrer';
    for (const attr of [...authorLink.attributes]) {
      if (attr.name.startsWith('data-gmr-media')) authorLink.removeAttribute(attr.name);
    }
    output.classList.add('gmr-media-after-link');
    output.append(controls);
    authorLink.after(output);
  } else if (containingLink && resource.kind !== 'image') {
    marker.replaceWith(document.createTextNode(resource.label));
    output.classList.add('gmr-media-after-link');
    output.append(controls);
    containingLink.after(output);
  } else {
    marker.replaceWith(output);
    if (containingLink) containingLink.after(controls);
    else output.append(controls);
  }
  return { resource, output, caption, frame, button: load, status, original, failed: false };
}

function showMediaFrame(slot: MediaSlot, show: boolean) {
  if (!slot.frame) return;
  const hasFrame = show && Boolean(slot.frame.style.aspectRatio);
  slot.frame.hidden = !hasFrame;
  slot.output.classList.toggle('gmr-media-reserved', hasFrame);
}

function releaseMedia(slot: MediaSlot) {
  slot.request?.abort();
  slot.request = undefined;
  const active = slot.active;
  slot.active = undefined;
  if (active instanceof HTMLMediaElement) active.pause();
  active?.removeAttribute('src');
  if (active instanceof HTMLMediaElement) active.load();
  active?.remove();
  if (slot.url) URL.revokeObjectURL(slot.url);
  slot.url = undefined;
  if (slot.imageCost) inlineImageBytes -= slot.imageCost;
  slot.imageCost = undefined;
  showMediaFrame(slot, true);
  slot.caption.hidden = false;
  slot.button?.removeAttribute('aria-disabled');
  if (slot.button) slot.button.hidden = false;
}

function createMediaPreview(markers: MediaMarker[], review: MarkdownReview) {
  const slots = markers.flatMap((entry) => {
    const resource = mediaResource(entry, review);
    return resource ? [mountMediaSlot(entry.marker, resource)] : [];
  });
  if (!slots.length) return undefined;
  const byOutput = new Map(slots.map((slot) => [slot.output, slot]));
  let visible = false;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const slot = byOutput.get(entry.target as HTMLElement);
      if (!slot || !visible) continue;
      if (entry.isIntersecting) load(slot);
      else if (slot.active || slot.request) {
        releaseMedia(slot);
        slot.status.textContent = '';
      }
    }
  }, { rootMargin: '120px 0px' });

  function fail(slot: MediaSlot) {
    releaseMedia(slot);
    slot.failed = true;
    slot.status.textContent = 'Media could not load.';
    if (slot.original) slot.original.hidden = false;
    if (slot.button) slot.button.hidden = true;
  }

  function load(slot: MediaSlot) {
    if (!visible || slot.request || slot.active || slot.failed) return;
    const request = new AbortController();
    slot.request = request;
    slot.status.textContent = 'Loading ' + slot.resource.kind + '…';
    slot.button?.setAttribute('aria-disabled', 'true');
    queueMedia(request.signal, async () => {
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]);
        const blob = await fetchMedia(slot.resource, signal);
        if (request.signal.aborted || slot.request !== request) return;
        slot.url = URL.createObjectURL(blob);
        if (slot.resource.kind === 'image') {
          const image = new Image();
          image.alt = slot.resource.label;
          image.decoding = 'async';
          slot.active = image;
          image.src = slot.url;
          await image.decode();
          if (request.signal.aborted || slot.request !== request) return;
          image.width = image.naturalWidth;
          image.height = image.naturalHeight;
          if (slot.frame) {
            const cost = blob.size + image.naturalWidth * image.naturalHeight * 4;
            if (inlineImageBytes + cost > inlineImageBudget) throw new Error('Inline image budget exceeded.');
            inlineImageBytes += cost;
            slot.imageCost = cost;
            slot.frame.style.width = image.naturalWidth + 'px';
            slot.frame.style.aspectRatio = image.naturalWidth + ' / ' + image.naturalHeight;
          }
          showMediaFrame(slot, false);
          slot.caption.hidden = true;
          slot.output.prepend(image);
        } else {
          const player = document.createElement(slot.resource.kind);
          player.controls = true;
          player.preload = 'metadata';
          if (player instanceof HTMLVideoElement) player.playsInline = true;
          slot.active = player;
          player.addEventListener('error', () => {
            if (slot.active === player) fail(slot);
          });
          player.src = slot.url;
          slot.output.append(player);
        }
        slot.request = undefined;
        slot.status.textContent = '';
        if (slot.button) slot.button.hidden = true;
      } catch {
        if (!request.signal.aborted && slot.request === request) fail(slot);
      }
    });
  }

  for (const slot of slots) {
    slot.button?.addEventListener('click', (event) => {
      if (event.isTrusted) load(slot);
    });
  }
  function setVisible(next: boolean) {
    if (visible === next) return;
    visible = next;
    if (visible) {
      for (const slot of slots) {
        if (!slot.button) observer.observe(slot.output);
      }
    } else {
      observer.disconnect();
      observer.takeRecords();
      for (const slot of slots) {
        releaseMedia(slot);
        slot.failed = false;
        slot.status.textContent = '';
        if (slot.original) slot.original.hidden = true;
      }
    }
  }
  return { setVisible, dispose: () => setVisible(false) };
}

function renderedLine(root: HTMLElement, block: MarkdownBlock, line: number): HTMLElement | null {
  const code = block.codeListings?.flatMap(listing => listing.lines).find(row => row.line === line);
  if (code) return root.querySelector(`[data-gmr-code-line="${code.id}"]`);
  const source = block.sourceRows?.find(row => row.line === line);
  if (source) return root.querySelector(`[data-gmr-source-row="${source.id}"]`);
  const item = block.listItems?.find(item => item.startLine === line && item.ownEndLine === line);
  if (item) {
    const entry = root.querySelector<HTMLElement>(`[data-gmr-list-item="${item.id}"]`);
    return entry?.querySelector('ul, ol') ? null : entry;
  }
  return block.startLine === line && block.endLine === line ? root : null;
}

function highlightFullLines(root: HTMLElement, block: MarkdownBlock) {
  const lines = block.anchors.flatMap(anchor => renderedLine(root, block, anchor.line) ?? []);
  if (lines.length === 0 && block.anchors.length === block.endLine - block.startLine + 1) {
    lines.push(root);
  }
  for (const line of lines) line.classList.add('gmr-full-line-change');
}

function highlightTableChange(old: HTMLTableRowElement, current: HTMLTableRowElement): boolean {
  if (old.cells.length !== current.cells.length) return false;
  const cells = Array.from(old.cells, (cell, index) => {
    const next = current.cells[index];
    const sameText = cell.textContent === next.textContent;
    return { cell, next, retained: sameText || highlightTextChange(cell, next) };
  });
  if (!cells.some(({ retained }) => retained)) return false;
  for (const { cell, next, retained } of cells) {
    if (retained) continue;
    cell.classList.add('gmr-full-line-change');
    next.classList.add('gmr-full-line-change');
  }
  return true;
}

function highlightPairedChanges(pair: MarkdownRow, old: HTMLElement, current: HTMLElement) {
  if (!pair.old || !pair.current || pair.old.anchors.length !== pair.current.anchors.length) return;
  for (const [index, anchor] of pair.old.anchors.entries()) {
    // Match positions within the aligned blocks, not across an inserted or removed source line.
    const counterpart = pair.current.anchors[index];
    if (anchor.line - pair.old.startLine !== counterpart.line - pair.current.startLine) continue;
    const oldLine = renderedLine(old, pair.old, anchor.line);
    const newLine = renderedLine(current, pair.current, counterpart.line);
    if (!oldLine || !newLine || oldLine.querySelector('[data-gmr-media]') || newLine.querySelector('[data-gmr-media]')) continue;

    const partial = oldLine instanceof HTMLTableRowElement && newLine instanceof HTMLTableRowElement
      ? highlightTableChange(oldLine, newLine)
      : highlightTextChange(oldLine, newLine);
    if (partial) {
      oldLine.classList.remove('gmr-full-line-change');
      newLine.classList.remove('gmr-full-line-change');
    }
  }
}

function makePreview(
  native: NativeFile,
  review: MarkdownReview,
  file: MarkdownFile,
  data: MarkdownRow[],
  anchors: LineAnchor[],
  nativeLines: Map<string, NativeLine | null>,
): Preview {
  const before = uiElement('div', 'gmr-preview');
  const after = uiElement('div', 'gmr-preview gmr-preview-after');
  before.dataset.gmrPreview = native.split ? 'split' : 'unified';
  after.dataset.gmrPreviewAfter = '';
  const build: PreviewBuild = { blocks: [], media: [], rangeBarriers: getRangeBarriers(data), nativeLines };

  function mountPair(pair: MarkdownRow, parent: HTMLElement) {
    const row = element('div', 'gmr-row');
    const changed = pair.kind === 'change';
    const firstPreviousRow = parent.lastElementChild;
    if (native.split) {
      row.classList.add('gmr-split');
      mountBlock(row, build, pair.old, 'old', changed);
      mountBlock(row, build, pair.current, 'new', changed);
      parent.append(row);
    } else if (changed) {
      for (const [side, block] of [['old', pair.old], ['new', pair.current]] as const) {
        if (!block) continue;
        const changeRow = element('div', 'gmr-row');
        mountBlock(changeRow, build, block, side, true);
        parent.append(changeRow);
      }
    } else {
      mountBlock(row, build, pair.current ?? pair.old, pair.current ? 'new' : 'old', false, pair.current ? pair.old : null);
      parent.append(row);
    }
    if (changed && pair.old && pair.current) {
      const first = firstPreviousRow ? firstPreviousRow.nextElementSibling : parent.firstElementChild;
      const last = parent.lastElementChild;
      const old = first?.querySelector<HTMLElement>('.gmr-removed .gmr-markdown');
      const current = last?.querySelector<HTMLElement>('.gmr-added .gmr-markdown');
      if (old && current) highlightPairedChanges(pair, old, current);
    }
  }

  for (const pair of data) {
    if (!native.split && pair.inlineList) {
      const list = element('div');
      for (const item of pair.inlineList) mountPair(item, list);
      for (const row of list.children) row.classList.add('gmr-inline-list-row');
      list.firstElementChild?.classList.add('gmr-inline-list-first');
      list.lastElementChild?.classList.add('gmr-inline-list-last');
      before.append(...list.children);
    } else {
      mountPair(pair, before);
    }
  }
  native.grid.before(before);
  native.grid.after(after);
  native.grid.classList.add('gmr-native-grid');
  return {
    native, review, file, anchors, before, after, blocks: build.blocks, rangeBarriers: build.rangeBarriers,
    media: createMediaPreview(build.media, review), gutterResize: observeProjectedGutters(build.blocks), visibleRows: [],
    rangeBusy: false,
  };
}

function highlightProjectedRow(block: PreviewBlock, state: 'active' | 'range-selected', enabled: boolean) {
  const projection = block.projection;
  if (!projection || projection.kind === 'item') return;
  const prefix = projection.kind === 'code' ? 'gmr-code-' : 'gmr-source-';
  projection.element.classList.toggle(prefix + state, enabled);
}

function undoSelection(preview: Preview) {
  if (preview.selected) {
    preview.selected.block.gutter.classList.remove('gmr-source-active');
    highlightProjectedRow(preview.selected.block, 'active', false);
  }
  for (const row of preview.visibleRows) row.classList.remove('gmr-native-visible');
  preview.visibleRows = [];
  preview.targetRow?.classList.remove('gmr-native-target');
  preview.targetRow = undefined;
  preview.native.grid.classList.remove('gmr-native-reviewing', 'gmr-range-pending');
  if (preview.after.childElementCount) preview.before.append(...preview.after.children);
  preview.selected = undefined;
}

function setPreviewVisible(preview: Preview, visible: boolean) {
  const hidden = !visible;
  if (preview.before.hidden !== hidden) preview.before.hidden = hidden;
  if (preview.after.hidden !== hidden) preview.after.hidden = hidden;
  if (preview.native.grid.classList.contains('gmr-concealed') !== visible) {
    preview.native.grid.classList.toggle('gmr-concealed', visible);
  }
  preview.media?.setVisible(visible);
}

function disposePreview(preview: Preview) {
  undoSelection(preview);
  preview.gutterResize?.disconnect();
  preview.media?.dispose();
  preview.before.remove();
  preview.after.remove();
  preview.native.grid.classList.remove('gmr-native-grid', 'gmr-concealed');
}

function markNativeTarget(preview: Preview, target: HTMLElement) {
  if (preview.targetRow === target) return;
  preview.targetRow?.classList.remove('gmr-native-target');
  target.classList.add('gmr-native-target');
  preview.targetRow = target;
}

function markNativeRows(preview: Preview, rows: HTMLElement[]) {
  if (rows.length === preview.visibleRows.length && rows.every((row, i) => row === preview.visibleRows[i])) return;
  for (const row of preview.visibleRows) row.classList.remove('gmr-native-visible');
  for (const row of rows) row.classList.add('gmr-native-visible');
  preview.visibleRows = rows;
}

function rapidToggleCell(file: NativeFile, line: NativeLine) {
  return file.split ? line.cell : line.row.querySelector('td.rd-line-number[data-position="old"]');
}

function moveRapidToggle(control: HTMLElement, file: NativeFile, line: NativeLine) {
  line.link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  return !control.hidden && control.parentElement === rapidToggleCell(file, line) && line.row.contains(control);
}

function primeRapidToggle(
  control: HTMLElement,
  file: NativeFile,
  target: NativeLine,
  lines: Map<string, NativeLine | null>,
) {
  const destination = rapidToggleCell(file, target);
  if (control.parentElement === destination) {
    // The native handler skips range calculation when the button is already at
    // its destination. Move it away first so an old selection cannot be reused.
    const neighbor = [...lines.values()].find((line) => line && !line.thread
      && !line.row.hasAttribute('data-expanded') && rapidToggleCell(file, line) !== destination);
    if (!neighbor || !moveRapidToggle(control, file, neighbor)) return false;
  }
  return moveRapidToggle(control, file, target);
}

function revealNativeLine(preview: Preview, block: PreviewBlock, line: NativeLine, action: Action['kind'], opened = false) {
  // Keep the GitLab grid and Vue forms mounted. Only move our rendered rows so that
  // the opened native line and form appear immediately below the selected block.
  undoSelection(preview);
  while (block.row.nextElementSibling) preview.after.append(block.row.nextElementSibling);
  markNativeTarget(preview, line.row);
  preview.native.grid.classList.add('gmr-native-reviewing');
  preview.selected = {
    target: line,
    block,
    action,
    deadline: performance.now() + 1_500,
    opened,
  };
  if (block.projection) block.gutter.classList.add('gmr-source-active');
  highlightProjectedRow(block, 'active', true);
}

function openNative(preview: Preview, block: PreviewBlock, action: Action, schedule: () => void) {
  if (preview.rangeBusy) return;
  const file = fileFromCard(preview.native.card);
  if (!file || file.grid !== preview.native.grid || file.split !== preview.native.split
      || !fileMatches(file, preview.file, preview.review)) return;
  const lines = nativeLines(file);
  if (!nativeChangesMatch(lines, preview.anchors)) return;
  const current = lines.get(lineKey(action.side, action.number));

  if (!current || (action.kind === 'comment' && (!current.comment || !exactChange(current, action.text ?? '')))) return;
  if (action.kind === 'thread' && !current.thread) return;

  preview.rangeAnchor = undefined;
  paintRange(preview);
  rangeMessage(preview, block);
  revealNativeLine(preview, block, current, action.kind);

  if (action.kind === 'thread') {
    if (!current.expanded) current.thread?.click();
  } else if (current.comment) {
    const control = current.comment;
    if (file.flavor === 'rapid') {
      if (!primeRapidToggle(control, file, current, lines)) {
        undoSelection(preview);
        return;
      }
    }
    control.click();
  }
  schedule();
  setTimeout(schedule, 1_550);
}

function nativeNoteCell(file: NativeFile, line: NativeLine) {
  const discussion = adjacentDiscussion(file, line.row);
  return file.split ? discussion?.children[line.side === 'old' ? 0 : 1] ?? null : discussion;
}

function activeNote(file: NativeFile, line: NativeLine, action: Action['kind']) {
  const discussion = adjacentDiscussion(file, line.row);
  if (action === 'thread') return line.expanded ? discussion : null;
  return nativeNoteCell(file, line)?.querySelector('textarea, form, [contenteditable="true"]') ? discussion : null;
}

function isOpenDraftControl(control: HTMLElement, row: HTMLElement) {
  if (getComputedStyle(control).visibility !== 'visible') return false;
  for (let node: HTMLElement | null = control; node && node !== row; node = node.parentElement) {
    if (node.matches('[hidden], [aria-hidden="true"], [inert]') || getComputedStyle(node).display === 'none') return false;
  }
  // Our projection can hide an entire native row. The editor still exists and
  // must count even when the row is concealed by the extension.
  return !row.matches('[hidden], [aria-hidden="true"], [inert]');
}

function nativeDraftProjection(preview: Preview, lines: Map<string, NativeLine | null>) {
  const file = preview.native;
  const selector = file.flavor === 'rapid' ? ':scope > tbody > ' + rapidNoteRow : ':scope > ' + classicNoteRow;
  let draftCell: Element | undefined;
  for (const row of file.grid.querySelectorAll<HTMLElement>(selector)) {
    const cells = file.split ? [...row.children] : [row];
    for (const cell of cells) {
      const composers = new Set<Element>();
      // GitLab's own Preview tab hides the editor while keeping its form open.
      for (const form of cell.querySelectorAll<HTMLElement>(newDiscussionComposer)) {
        if (isOpenDraftControl(form, row)) composers.add(form);
      }
      for (const editor of cell.querySelectorAll<HTMLElement>(draftEditorSelector)) {
        if (editor.matches(':disabled, [readonly], [aria-readonly="true"]') || !isOpenDraftControl(editor, row)) continue;
        if (editor.closest(existingDiscussionEditor)) {
          const value = editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent;
          if (!value?.trim()) continue;
        }
        const composer = editor.closest(draftComposerSelector) ?? editor.closest('form');
        composers.add(composer && cell.contains(composer) ? composer : cell);
      }
      if (!composers.size) continue;
      if (draftCell || composers.size > 1) return { requiresRaw: true };
      draftCell = cell;
    }
  }
  if (!draftCell) return { requiresRaw: false };

  let draft: ProjectedDraft | undefined;
  for (const line of lines.values()) {
    if (!line || nativeNoteCell(file, line) !== draftCell || preview.rangeBarriers[line.side].has(line.number)) continue;
    const block = gutterForLine(preview.blocks, line);
    if (block && (!draft || line.side === block.source.side)) draft = { line, block };
  }
  return { requiresRaw: !draft, draft };
}

function sameNativeHunk(file: NativeFile, start: NativeLine, end: NativeLine) {
  if (start.row === end.row || start.row.parentElement !== end.row.parentElement) return false;
  for (let row = start.row.nextElementSibling; row; row = row.nextElementSibling) {
    if (row === end.row) return true;
    if (file.flavor === 'rapid') {
      if (row.matches('[data-hunk-header]') || row.querySelector('[data-change="meta"]')) return false;
    } else if (row.matches('.match') || row.querySelector('.old-nonewline, .new-nonewline, .conflict_marker')) {
      return false;
    }
  }
  return false;
}

function dragEvent(target: HTMLElement, type: string, transfer: DataTransfer, point?: { x: number; y: number }) {
  target.dispatchEvent(new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    dataTransfer: transfer,
    clientX: point?.x,
    clientY: point?.y,
  }));
}

function classicLineForm(file: NativeFile, line: NativeLine) {
  const note = nativeNoteCell(file, line);
  const form = note?.querySelector<HTMLFormElement>('form[data-line-code]');
  return note && form?.dataset.lineCode === line.cell.id ? { note, form } : null;
}

function emptyNativeEditor(form: HTMLFormElement) {
  const editors = [...form.querySelectorAll<HTMLElement>('textarea, [contenteditable="true"]')];
  return editors.length > 0 && editors.every((editor) =>
    editor instanceof HTMLTextAreaElement ? editor.value === '' : editor.textContent === '');
}

async function openClassicRange(preview: Preview, file: NativeFile, start: NativeLine, end: NativeLine) {
  if (!end.comment || activeNote(file, end, 'comment')) return false;

  // Classic's official composer has a native start-line select. Stage only a
  // newly opened end form while choosing its exact start; don't change a draft.
  end.comment.click();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const composer = classicLineForm(file, end);
  if (!composer || !emptyNativeEditor(composer.form)) return false;
  const select = composer.note.querySelector<HTMLSelectElement>('select#comment-line-start');
  const caption = (start.changed ? (start.side === 'old' ? '-' : '+') : '') + start.number;
  const options = select ? [...select.options].filter((option) => !option.disabled && option.text.trim() === caption) : [];

  if (preview.before.isConnected && !preview.before.hidden && select && !select.disabled && options.length === 1) {
    const [option] = options;
    select.selectedIndex = option.index;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (select.isConnected && select.selectedOptions[0] === option) return true;
  }
  if (emptyNativeEditor(composer.form)) composer.form.querySelector<HTMLElement>('button.js-close-discussion-note-form')?.click();
  return false;
}

function probeRapidEndpoint(file: NativeFile, end: NativeLine) {
  const bounds = end.cell.getBoundingClientRect();
  const left = Math.max(bounds.left, 0);
  const right = Math.min(bounds.right, innerWidth);
  const top = Math.max(bounds.top, 0);
  const bottom = Math.min(bounds.bottom, innerHeight);
  if (right <= left || bottom <= top || !file.grid.contains(end.cell)) return null;
  const x = Math.floor((left + right) / 2);
  const y = Math.floor((top + bottom) / 2);
  return document.elementFromPoint(x, y)?.closest('tr') === end.row ? { x, y } : null;
}

function rapidHighlight(line: NativeLine, edge: 'start' | 'end') {
  return line.row.dataset.highlight?.split(/\s+/).includes(edge) ?? false;
}

function openRapidRange(
  file: NativeFile,
  start: NativeLine,
  end: NativeLine,
  lines: Map<string, NativeLine | null>,
) {
  if (file.card.hasAttribute('data-line-range-dragging') || file.card.hasAttribute('data-line-range-editing')) {
    return false;
  }
  const control = file.card.closest('[data-rapid-diffs]')?.querySelector<HTMLElement>('[data-new-discussion-toggle]');
  const origin = !start.thread && !start.row.hasAttribute('data-expanded') ? start : end;
  const target = origin === start ? end : start;
  if (!control?.draggable || !available(control) || origin.thread || origin.row.hasAttribute('data-expanded')
      || !primeRapidToggle(control, file, origin, lines)) {
    return false;
  }
  file.grid.classList.add('gmr-range-probe');
  target.row.classList.add('gmr-range-probe-row');
  const transfer = new DataTransfer();
  try {
    if (!probeRapidEndpoint(file, target)) return false;
    dragEvent(control, 'dragstart', transfer);
    const dragging = control.hasAttribute('data-dragging');
    const draggingFile = file.card.hasAttribute('data-line-range-dragging');
    if (!dragging && !draggingFile) return false;
    const point = dragging && draggingFile ? probeRapidEndpoint(file, target) : null;
    if (point) dragEvent(target.cell, 'dragover', transfer, point);
    const confirmed = Boolean(point) && rapidHighlight(start, 'start') && rapidHighlight(end, 'end');
    if (!confirmed) {
      // GitLab's dragend resets drag state and clicks its toggle. Suppress that
      // one click if the native UI did not confirm both requested endpoints.
      const cancel = (event: Event) => {
        if (event.target !== control) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      // Rapid Diffs delegates clicks in capture phase on its root.
      window.addEventListener('click', cancel, true);
      try {
        dragEvent(control, 'dragend', transfer);
      } finally {
        window.removeEventListener('click', cancel, true);
      }
    } else {
      dragEvent(control, 'dragend', transfer);
    }
    return confirmed;
  } finally {
    target.row.classList.remove('gmr-range-probe-row');
    file.grid.classList.remove('gmr-range-probe');
  }
}

function rangeMessage(preview: Preview, block: PreviewBlock, message?: string) {
  preview.rangeStatus?.remove();
  preview.rangeStatus = undefined;
  if (!message) return;
  const notice = element('div', 'gmr-range-status gl-text-subtle');
  notice.setAttribute('role', 'status');
  notice.textContent = message;
  block.cell.append(notice);
  preview.rangeStatus = notice;
}

function paintRange(preview: Preview, anchor?: PreviewBlock, focus?: PreviewBlock) {
  const first = anchor?.source;
  const second = focus?.source ?? first;
  for (const block of preview.blocks) {
    const { block: data, side } = block.source;
    const selected = Boolean(!block.rangeHandle.hidden && first && second && side === first.side && second.side === first.side
      && data.startLine <= Math.max(first.block.endLine, second.block.endLine)
      && data.endLine >= Math.min(first.block.startLine, second.block.startLine));
    block.gutter.classList.toggle('gmr-range-selected', selected);
    highlightProjectedRow(block, 'range-selected', selected);
    block.rangeHandle.setAttribute('aria-pressed', String(block === anchor));
  }
}

async function openNativeRange(preview: Preview, anchor: PreviewBlock, focus: PreviewBlock, schedule: () => void) {
  if (preview.rangeBusy || !preview.before.isConnected || preview.before.hidden) return;
  const first = anchor.source.block.startLine <= focus.source.block.startLine ? anchor : focus;
  const last = anchor.source.block.endLine > focus.source.block.endLine ? anchor : focus;
  const side = first.source.side;
  const from = first.source.block.startLine;
  const to = last.source.block.endLine;
  const unsupported = 'Choose a range on one side within the same loaded GitLab diff section.';
  if (anchor.source.side !== focus.source.side || from >= to) {
    rangeMessage(preview, focus, unsupported);
    return;
  }
  const barrier = [...preview.rangeBarriers[side]].find(([line]) => line >= from && line <= to);
  if (barrier) {
    rangeMessage(preview, focus, barrier[1] === 'table'
      ? 'This range includes a table separator. Switch to Raw to comment on it.'
      : 'Choose code lines within the listing, or use Raw for the fence.');
    return;
  }
  const file = fileFromCard(preview.native.card);
  if (!file || file.grid !== preview.native.grid || file.split !== preview.native.split
      || !fileMatches(file, preview.file, preview.review)) {
    rangeMessage(preview, focus, unsupported);
    return;
  }
  const lines = nativeLines(file);
  const start = lines.get(lineKey(side, from));
  const end = lines.get(lineKey(side, to));
  if (!start || !end || !nativeChangesMatch(lines, preview.anchors) || !sameNativeHunk(file, start, end)) {
    rangeMessage(preview, focus, unsupported);
    return;
  }
  for (let line = from; line <= to; line += 1) {
    if (!lines.get(lineKey(side, line))) {
      rangeMessage(preview, focus, unsupported);
      return;
    }
  }
  if (activeNote(file, end, 'comment')) {
    rangeMessage(preview, focus, 'A draft is already open on the last line. Finish or cancel it first.');
    return;
  }
  rangeMessage(preview, focus);
  preview.rangeBusy = true;
  revealNativeLine(preview, last, end, 'comment');
  try {
    if (preview.selected) {
      preview.selected.range = true;
      if (file.flavor === 'classic') {
        preview.selected.pendingRange = true;
        file.grid.classList.add('gmr-range-pending');
      }
    }
    const opened = file.flavor === 'classic'
      ? await openClassicRange(preview, file, start, end)
      : openRapidRange(file, start, end, lines);
    if (!opened) {
      undoSelection(preview);
      rangeMessage(preview, focus, 'GitLab could not open this range. Try a smaller range or switch to Raw.');
    }
  } catch {
    undoSelection(preview);
    rangeMessage(preview, focus, 'GitLab could not open this range. Try a smaller range or switch to Raw.');
  } finally {
    if (preview.selected) preview.selected.pendingRange = false;
    file.grid.classList.remove('gmr-range-pending');
    preview.rangeBusy = false;
    schedule();
    setTimeout(schedule, 1_550);
  }
}

function connectRangeControls(preview: Preview, schedule: () => void) {
  const gutters = new Map(preview.blocks.map((block) => [block.gutter, block]));
  const cells = new Map<HTMLElement, PreviewBlock[]>();
  for (const block of preview.blocks) {
    const siblings = cells.get(block.cell) ?? [];
    siblings.push(block);
    cells.set(block.cell, siblings);
  }
  let drag: AbortController | undefined;
  let suppressPointerClick = false;

  function choose(anchor: PreviewBlock, focus: PreviewBlock) {
    preview.rangeAnchor = anchor;
    paintRange(preview, anchor, focus);
    void openNativeRange(preview, anchor, focus, schedule);
  }

  function atPointer(pointer: PointerEvent) {
    const { clientX, clientY } = pointer;
    const hit = document.elementFromPoint(clientX, clientY);
    const gutter = hit?.closest<HTMLElement>('.gmr-gutter');
    const direct = gutter && gutters.get(gutter);
    if (direct && !direct.rangeHandle.hidden) return direct;

    // The control itself is only one line tall, while a rendered block or
    // list item can wrap. Keep its left gutter usable below the number.
    const cell = hit?.closest<HTMLElement>('.gmr-cell');
    if (!cell) return undefined;
    let nearest: PreviewBlock | undefined;
    for (const block of cells.get(cell) ?? []) {
      if (block.gutter.hidden || block.rangeHandle.hidden || block.hideWithoutActions
          || (nearest && nearest.depth >= block.depth)) continue;
      const { left, right } = block.gutter.getBoundingClientRect();
      const { top, bottom } = (block.projection?.element ?? cell).getBoundingClientRect();
      if (clientX >= left && clientX < right && clientY >= top && clientY < bottom) nearest = block;
    }
    return nearest;
  }

  function startDrag(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    suppressPointerClick = false;
    if (event.shiftKey || preview.rangeBusy) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('[data-gmr-thread], [data-gmr-choices]')) return;
    const gutter = target.closest<HTMLElement>('.gmr-gutter');
    const origin = gutter && gutters.get(gutter);
    if (!origin || origin.rangeHandle.hidden) return;

    const active = new AbortController();
    drag = active;
    let moved = false;
    let painted: PreviewBlock | undefined;
    const options = { signal: active.signal, capture: true };

    function finish() {
      active.abort();
      drag = undefined;
    }

    function cancel() {
      finish();
      if (moved) paintRange(preview, preview.rangeAnchor);
    }

    window.addEventListener('pointermove', (pointer) => {
      if (pointer.pointerId !== event.pointerId) return;
      if (!moved && Math.hypot(pointer.clientX - event.clientX, pointer.clientY - event.clientY) <= 5) return;
      moved = true;
      const focus = atPointer(pointer);
      const next = focus?.source.side === origin.source.side ? focus : origin;
      if (painted === next) return;
      painted = next;
      paintRange(preview, origin, next);
    }, options);
    window.addEventListener('pointerup', (pointer) => {
      if (pointer.pointerId !== event.pointerId) return;
      finish();
      if (!moved) return;
      suppressPointerClick = true;
      const focus = atPointer(pointer);
      if (focus && focus !== origin) choose(origin, focus);
      else paintRange(preview, preview.rangeAnchor);
    }, options);
    window.addEventListener('pointercancel', (pointer) => {
      if (pointer.pointerId === event.pointerId) cancel();
    }, options);
    window.addEventListener('blur', (event) => {
      if (event.target === window) cancel();
    }, options);
  }

  for (const container of [preview.before, preview.after]) {
    container.addEventListener('pointerdown', startDrag);
    container.addEventListener('click', (event) => {
      if (!suppressPointerClick || !event.isTrusted || event.detail === 0) return;
      // Only a click generated by the completed pointer gesture is swallowed.
      // A fresh pointerdown, a keyboard activation, and GitLab's native
      // programmatic click all retain their regular behavior.
      suppressPointerClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  for (const block of preview.blocks) {
    const handle = block.rangeHandle;
    handle.addEventListener('click', (event) => {
      if (event instanceof PointerEvent && event.pointerType === 'touch') handle.focus({ preventScroll: true });
      if (event.shiftKey && preview.rangeAnchor) {
        choose(preview.rangeAnchor, block);
      } else {
        rangeMessage(preview, block);
        preview.rangeAnchor = block;
        paintRange(preview, block);
      }
    });
    handle.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        preview.rangeAnchor = undefined;
        paintRange(preview);
        rangeMessage(preview, block);
      }
      if (event.shiftKey && (event.key === 'Enter' || event.key === ' ') && preview.rangeAnchor) {
        event.preventDefault();
        choose(preview.rangeAnchor, block);
      }
    });
  }
}

function revealNativeDraft(preview: Preview, draft?: ProjectedDraft) {
  if (!draft) return;
  const selected = preview.selected;
  if (selected?.action === 'comment' && selected.target.side === draft.line.side
      && selected.target.number === draft.line.number && selected.block === draft.block) {
    selected.opened = true;
    return;
  }
  revealNativeLine(preview, draft.block, draft.line, 'comment', true);
}

function syncSelection(preview: Preview, lines: Map<string, NativeLine | null>) {
  const selected = preview.selected;
  if (!selected || selected.pendingRange) return;

  const line = lines.get(lineKey(selected.target.side, selected.target.number));
  const note = line ? activeNote(preview.native, line, selected.action) : null;
  if (line && note) {
    const first = !selected.opened;
    selected.opened = true;
    markNativeTarget(preview, line.row);
    markNativeRows(preview, [note]);
    const projected = selected.block.projection;
    if (first && (selected.action === 'thread' || selected.range || projected)) {
      const editor = selected.range || (projected && selected.action === 'comment')
        ? nativeNoteCell(preview.native, line)?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
        : null;
      const focus = editor ?? note;
      const bounds = focus.getBoundingClientRect();
      if (bounds.top > window.innerHeight || bounds.bottom < 0) focus.scrollIntoView({ block: 'nearest' });
      editor?.focus({ preventScroll: true });
    }
  } else if (!line || selected.opened || performance.now() > selected.deadline) {
    undoSelection(preview);
    if (selected.range) {
      preview.rangeAnchor = undefined;
      paintRange(preview);
    }
  }
}

function syncBlocks(preview: Preview, lines: Map<string, NativeLine | null>, schedule: () => void) {
  syncSelection(preview, lines);
  const threads = threadActions(preview, lines);

  for (const block of preview.blocks) {
    const comments = commentActions(block, lines);
    const discussions = threads.get(block) ?? [];
    const activeBlank = block.projection?.kind === 'blank' && preview.selected?.block === block;
    const signature = JSON.stringify([comments, discussions, activeBlank]);
    if (signature === block.signature) continue;
    block.signature = signature;
    block.gutter.hidden = block.hideWithoutActions && !activeBlank && comments.length === 0 && discussions.length === 0;
    if (block.projection?.kind === 'blank') block.projection.element.hidden = block.gutter.hidden;
    block.controls.replaceChildren();
    for (const actions of [comments, discussions]) {
      if (!actions.length) continue;
      const trigger = button(actions === comments ? '+' : '', 'gmr-action gl-button btn btn-default btn-sm');
      if (actions === comments) {
        trigger.dataset.gmrComment = '';
        trigger.setAttribute('aria-label', 'Comment on a changed line');
      } else {
        trigger.dataset.gmrThread = '';
        trigger.setAttribute('aria-label', 'Open GitLab discussion');
        trigger.append(discussionIcon());
      }
      if (block.gutter.hasAttribute('data-gmr-unpositioned-actions')) {
        const label = actions.length === 1
          ? (actions === comments ? 'Comment on ' : 'Open discussion on ')
            + (actions[0].side === 'old' ? 'old' : 'new') + ' source line ' + actions[0].number
          : actions === comments ? 'Choose a changed source line' : 'Choose a source line discussion';
        trigger.setAttribute('aria-label', label);
        trigger.title = label;
      }
      if (actions.length > 1) trigger.setAttribute('aria-expanded', 'false');
      trigger.addEventListener('click', () => selectActions(actions, trigger, (action) =>
        openNative(preview, block, action, schedule)));
      block.controls.append(trigger);
    }
  }
}

function diffSettingsButton(app: HTMLElement) {
  return app.querySelector<HTMLButtonElement>('button.js-show-diff-settings');
}

function toolbar(app: HTMLElement) {
  const settings = diffSettingsButton(app);
  return app.querySelector<HTMLElement>('[data-view-settings]')?.parentElement
    ?? settings?.closest('.gl-new-dropdown')?.parentElement
    ?? settings?.parentElement?.parentElement
    ?? null;
}

function footerSetting(app: HTMLElement) {
  const settings = diffSettingsButton(app);
  if (!settings) return null;
  const dropdown = settings.closest('.gl-new-dropdown');
  const linkedId = settings.getAttribute('aria-controls');
  const linked = linkedId ? document.getElementById(linkedId) : null;
  const panel = linked?.matches('[data-testid="base-dropdown-menu"], .gl-new-dropdown-panel')
      && (dropdown ?? app).contains(linked)
    ? linked
    : dropdown?.querySelector('[data-testid="base-dropdown-menu"], .gl-new-dropdown-panel');
  if (!panel) return null;
  const sample = panel.querySelector<HTMLElement>('[data-testid="file-by-file"]')
    ?? panel.querySelector<HTMLElement>('[data-testid="show-whitespace"]');
  const row = sample?.closest<HTMLElement>('.gl-form-checkbox') ?? sample;
  if (!row || row.closest('[role="listbox"]') || !panel.contains(row)) return null;
  return row.querySelector('input[type="checkbox"]') ? row : null;
}

function createViewSetting(nativeSetting: HTMLElement, changed: (checked: boolean) => void): ViewSetting {
  const isCustom = nativeSetting.querySelector('input.custom-control-input') !== null;
  const row = uiElement('div', 'gmr-view-setting gl-form-checkbox ' + (isCustom ? 'custom-control custom-checkbox' : 'form-check'));
  row.dataset.gmrViewSetting = '';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.id = 'gmr-compare-markdown-view';
  checkbox.className = isCustom ? 'custom-control-input' : 'form-check-input';
  checkbox.setAttribute('aria-keyshortcuts', viewShortcut);
  const label = document.createElement('label');
  label.htmlFor = checkbox.id;
  label.className = isCustom ? 'custom-control-label' : 'form-check-label';
  label.textContent = 'Markdown view';
  checkbox.addEventListener('change', () => changed(checkbox.checked));
  row.append(checkbox, label);
  return { row, checkbox };
}

function changesApp() {
  const rapid = document.querySelector<HTMLElement>('[data-rapid-diffs]');
  if (rapid?.getClientRects().length) return rapid;
  return document.querySelector<HTMLElement>('#diffs') ?? rapid;
}

function readHash(url: URL) {
  try {
    return decodeURIComponent(url.hash.slice(1));
  } catch {
    return '';
  }
}

function linkedCard(url: URL) {
  const id = readHash(url);
  if ((!id && !url.searchParams.has('line')) || id.startsWith('diff-content-')) return null;
  const target = document.getElementById(id);
  if (target?.matches(fileCards)) return null;
  const card = target?.closest<HTMLElement>(fileCards);
  if (card) return card;
  const hash = url.searchParams.get('file');
  if (hash && /^\w+$/.test(hash)) return document.getElementById(hash)?.closest<HTMLElement>(fileCards) ?? null;
  const path = url.searchParams.get('file_path') ?? url.searchParams.get('new_path') ?? url.searchParams.get('old_path');
  if (!path) return null;
  return [...document.querySelectorAll<HTMLElement>(fileCards)].find((item) =>
    item.dataset.path === path || readFileData(item)?.new_path === path) ?? null;
}

function captureScroll(app: HTMLElement): PendingScroll | null {
  let nearest: PendingScroll | null = null;
  for (const card of app.querySelectorAll<HTMLElement>(fileCards)) {
    const bounds = card.getBoundingClientRect();
    if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) continue;
    if (!nearest || Math.abs(bounds.top) < Math.abs(nearest.top)) nearest = { card, top: bounds.top };
  }
  return nearest;
}

function restoreScroll(anchor: PendingScroll | null) {
  if (!anchor?.card.isConnected) return;
  const change = anchor.card.getBoundingClientRect().top - anchor.top;
  if (Math.abs(change) < 1) return;
  let parent = anchor.card.parentElement;
  while (parent && parent !== document.body) {
    const overflow = getComputedStyle(parent).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && parent.scrollHeight > parent.clientHeight) {
      parent.scrollBy({ top: change, behavior: 'instant' });
      return;
    }
    parent = parent.parentElement;
  }
  window.scrollBy({ top: change, behavior: 'instant' });
}

function updateModeLabel(control: HTMLButtonElement, view: View) {
  control.textContent = 'View: ' + (view === 'markdown' ? 'Markdown' : 'Raw');
  control.setAttribute('aria-pressed', String(view === 'markdown'));
}

function isOwn(node: Node) {
  return node instanceof Element && Boolean(node.closest(own));
}

function ignoreMutation(mutation: MutationRecord) {
  if (isOwn(mutation.target)) return true;
  if (mutation.type === 'childList') {
    const affected = [...mutation.addedNodes, ...mutation.removedNodes];
    return affected.length > 0 && affected.every(isOwn);
  }
  if (mutation.attributeName === 'style') {
    const node = mutation.target;
    return !(node instanceof HTMLElement && node.closest('.gmr-native-grid') && node.closest(classicNoteRow + ', ' + rapidNoteRow));
  }
  if (mutation.attributeName !== 'class' || !(mutation.target instanceof HTMLElement)) return false;
  const before = new Set((mutation.oldValue ?? '').split(/\s+/).filter((value) => value && !value.startsWith('gmr-')));
  const current = Array.from(mutation.target.classList).filter((value) => !value.startsWith('gmr-'));
  return before.size === current.length && current.every((value) => before.has(value));
}

function start() {
  let enabled = false;
  let view: View = 'markdown';
  let page: Page | undefined;
  let control: HTMLButtonElement | undefined;
  let menuControl: ViewSetting | undefined;
  let scheduled = false;
  let scroll: PendingScroll | null = null;
  let app: HTMLElement | null = null;
  let markedCards = new Set<HTMLElement>();
  let refreshRequired = false;

  function clearPage() {
    page?.abort.abort();
    for (const preview of page?.files.values() ?? []) disposePreview(preview);
    page = undefined;
    for (const card of markedCards) card.classList.remove('gmr-markdown-card');
    markedCards.clear();
  }

  function markMarkdownCards(app: HTMLElement) {
    const next = new Set([...app.querySelectorAll<HTMLElement>(fileCards)].filter(markdownCard));
    for (const card of markedCards) {
      if (!next.has(card)) card.classList.remove('gmr-markdown-card');
    }
    for (const card of next) {
      if (!card.classList.contains('gmr-markdown-card')) card.classList.add('gmr-markdown-card');
    }
    markedCards = next;
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      refresh();
    });
  }

  function setView(next: View) {
    if (!enabled || !app?.isConnected || !isChanges(new URL(location.href)) || next === view) return;
    scroll = captureScroll(app);
    view = next;
    refreshRequired = true;
    void chrome.storage.local.set({ [settingsKey]: view }).catch(() => undefined);
    schedule();
  }

  function toggle() {
    setView(view === 'markdown' ? 'raw' : 'markdown');
  }

  function shortcutAvailable() {
    return enabled && Boolean(app?.isConnected && (control?.isConnected || menuControl?.row.isConnected))
      && isChanges(new URL(location.href));
  }

  function toggleFromShortcut() {
    if (shortcutAvailable() && !isEditable(document.activeElement)) toggle();
  }

  function applySettings(data: Record<string, unknown>) {
    const origins = data.enabledOrigins;
    enabled = Array.isArray(origins) && origins.includes(location.origin);
    view = data[settingsKey] === 'raw' ? 'raw' : 'markdown';
    schedule();
  }

  function mountControl(target: HTMLElement) {
    if (control?.parentElement === target) return;
    control?.remove();
    control = button('', 'gmr-view gl-button btn btn-default btn-md');
    control.dataset.gmrUi = '';
    control.dataset.gmrView = '';
    control.setAttribute('aria-label', 'Markdown view');
    control.setAttribute('aria-keyshortcuts', viewShortcut);
    control.title = 'Switch between Markdown and raw diff (' + viewShortcutLabel + ')';
    updateModeLabel(control, view);
    control.addEventListener('click', toggle);
    target.prepend(control);
  }

  function mountMenuControl(target: HTMLElement | null) {
    if (!target || target.nextElementSibling !== menuControl?.row) {
      menuControl?.row.remove();
      menuControl = undefined;
      if (!target) return;
      menuControl = createViewSetting(target, (checked) => setView(checked ? 'markdown' : 'raw'));
      target.after(menuControl.row);
    }
    if (menuControl) menuControl.checkbox.checked = view === 'markdown';
  }

  function getReview(current: Page, url: URL) {
    if (current.review) return current.review;
    current.review = loadMarkdownReview(url, current.abort.signal, relativeUrlRoot(url));
    current.review.catch(() => undefined);
    return current.review;
  }

  function getData(current: Page, review: MarkdownReview, file: MarkdownFile) {
    let promise = current.data.get(file);
    if (!promise) {
      promise = loadMarkdownFile(review, file, current.abort.signal);
      promise.catch(() => undefined);
      current.data.set(file, promise);
    }
    return promise;
  }

  async function getNativeReview(current: Page, file: NativeFile, url: URL) {
    const review = await getReview(current, url);
    if (file.flavor === 'classic' || !file.refs || rapidVersionMatches(file, review)) return review;
    const key = refsKey(file.refs);
    let promise = current.nativeReviews.get(key);
    if (!promise) {
      promise = loadNativeMarkdownReview(review, file.refs, current.abort.signal);
      current.nativeReviews.set(key, promise);
    }
    return promise;
  }

  const loading = new Set<HTMLElement>();

  async function renderFile(current: Page, native: NativeFile, url: URL) {
    if (loading.has(native.grid)) return;
    loading.add(native.grid);
    try {
      const review = await getNativeReview(current, native, url);
      const matches = review.files.filter((data) => fileMatches(native, data, review));
      if (matches.length !== 1) return;
      const [file] = matches;
      const data = await getData(current, review, file);
      if (page !== current || view !== 'markdown' || !native.grid.isConnected || linkedCard(new URL(location.href)) === native.card) return;
      const live = fileFromCard(native.card);
      if (!live || live.grid !== native.grid || !fileMatches(live, file, review)) return;
      const lines = nativeLines(live);
      const anchors = getAnchors(data);
      if (!nativeChangesMatch(lines, anchors)) return;
      const mountedScroll = app ? captureScroll(app) : null;
      const existing = current.files.get(native.card);
      if (existing) disposePreview(existing);
      const preview = makePreview(live, review, file, data, anchors, lines);
      current.files.set(native.card, preview);
      connectRangeControls(preview, schedule);
      const { requiresRaw, draft } = nativeDraftProjection(preview, lines);
      const visible = !requiresRaw;
      if (visible) {
        revealNativeDraft(preview, draft);
        syncBlocks(preview, lines, schedule);
      }
      setPreviewVisible(preview, visible);
      restoreScroll(mountedScroll);
    } catch {
      // Leave GitLab's original diff visible for unavailable or unsupported files.
    } finally {
      loading.delete(native.grid);
      const live = fileFromCard(native.card);
      if (live && live.grid === native.grid && refsKey(live.refs) !== refsKey(native.refs)) schedule();
    }
  }

  function refresh() {
    const url = new URL(location.href);
    const nextApp = enabled && isChanges(url) ? changesApp() : null;
    if (app !== nextApp) {
      clearPage();
      app = nextApp;
    }
    if (!app) {
      control?.remove();
      control = undefined;
      mountMenuControl(null);
      return;
    }

    const target = toolbar(app);
    if (target) mountControl(target);
    if (control) updateModeLabel(control, view);
    mountMenuControl(footerSetting(app));

    const key = pageKey(url);
    if (page?.key !== key) {
      clearPage();
      page = { key, abort: new AbortController(), data: new Map(), files: new Map(), nativeReviews: new Map() };
    }
    markMarkdownCards(app);
    const current = page;
    const link = linkedCard(url);
    for (const [card, preview] of current.files) {
      if (!app.contains(card) || !card.contains(preview.native.grid)) {
        disposePreview(preview);
        current.files.delete(card);
        continue;
      }
      const native = fileFromCard(card);
      if (!native) {
        setPreviewVisible(preview, false);
        continue;
      }
      if (native.split !== preview.native.split || native.grid !== preview.native.grid
          || !fileMatches(native, preview.file, preview.review)) {
        disposePreview(preview);
        current.files.delete(card);
        continue;
      }
      const lines = nativeLines(native);
      const verified = nativeChangesMatch(lines, preview.anchors);
      const canProject = view === 'markdown' && card !== link && verified && !native.card.hasAttribute('data-line-range-editing');
      const drafts = canProject && !preview.rangeBusy ? nativeDraftProjection(preview, lines) : undefined;
      const visible = canProject && !drafts?.requiresRaw;
      if (visible) {
        if (preview.before.hidden) revealNativeDraft(preview, drafts?.draft);
        syncBlocks(preview, lines, schedule);
      }
      setPreviewVisible(preview, visible);
    }
    if (view === 'markdown') {
      for (const card of markedCards) {
        if (card === link || current.files.has(card)) continue;
        const native = fileFromCard(card);
        if (native) void renderFile(current, native, url);
      }
    }

    if (refreshRequired) {
      restoreScroll(scroll);
      scroll = null;
      refreshRequired = false;
    }
  }

  const observer = new MutationObserver((mutations) => {
    if (enabled && mutations.some((mutation) => !ignoreMutation(mutation))) schedule();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      'class', 'open', 'hidden', 'data-path', 'data-file-data', 'aria-disabled', 'data-collapsed', 'data-line-range-editing',
      'disabled', 'readonly', 'aria-hidden', 'aria-readonly', 'contenteditable', 'inert', 'style',
    ],
    childList: true,
    subtree: true,
  });
  document.addEventListener('input', ({ target }) => {
    if (enabled && target instanceof Element && target.closest('.gmr-native-grid')
        && target.closest(existingDiscussionEditor)) schedule();
  }, true);
  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);
  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.isComposing || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey
        || event.code !== 'KeyM' || isEditable(event.composedPath()[0] ?? event.target) || !shortcutAvailable()) return;
    // Chromium routes the profile key to content first when the page has focus.
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) toggleFromShortcut();
  }, true);
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('currententrychange', schedule);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === toggleMessage) toggleFromShortcut();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if ('enabledOrigins' in changes) {
      void chrome.storage.local.get(storageKeys).then(applySettings).catch(() => undefined);
    }
  });
  void chrome.storage.local.get(storageKeys).then(applySettings).catch(() => undefined);
}

if (!state.gitlabMarkdownReviewInstalled) {
  state.gitlabMarkdownReviewInstalled = true;
  start();
}
