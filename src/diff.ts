import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import go from 'highlight.js/lib/languages/go';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import MarkdownIt from 'markdown-it';
import Token from 'markdown-it/lib/token.mjs';

export interface LineAnchor {
  side: 'old' | 'new';
  line: number;
  text: string;
}

export interface MarkdownListItem {
  id: string;
  startLine: number;
  endLine: number;
  ownEndLine: number;
  depth: number;
  anchors: LineAnchor[];
}

export interface MarkdownCodeLine {
  id: string;
  line: number;
  html: string;
  anchor?: LineAnchor;
}

export interface MarkdownCodeListing {
  id: string;
  startLine: number;
  endLine: number;
  lines: MarkdownCodeLine[];
}

export interface MarkdownSourceRow {
  id: string;
  line: number;
  kind: 'table' | 'prose';
  anchor?: LineAnchor;
}

export interface MarkdownBlock {
  html: string;
  startLine: number;
  endLine: number;
  anchors: LineAnchor[];
  blank?: boolean;
  listItems?: MarkdownListItem[];
  codeListings?: MarkdownCodeListing[];
  sourceRows?: MarkdownSourceRow[];
  sourceRowBarriers?: number[];
}

export interface MarkdownRow {
  kind: 'context' | 'change';
  old: MarkdownBlock | null;
  current: MarkdownBlock | null;
  inlineList?: MarkdownRow[];
}

export interface MarkdownFile {
  oldPath: string;
  newPath: string;
  added: boolean;
  deleted: boolean;
  renamed: boolean;
  patch: string | null;
}

export interface MarkdownReview {
  versionId: number;
  baseSha: string;
  startSha: string;
  headSha: string;
  files: MarkdownFile[];
  apiRoot: string;
  targetProjectId: number;
  sourceProjectId: number | null;
  targetProjectUrl?: string;
  sourceProjectUrl?: string;
}

interface DiffRefs {
  base_sha: string;
  start_sha: string;
  head_sha: string;
}

interface MergeRequest {
  target_project_id: number;
  source_project_id: number | null;
  diff_refs?: DiffRefs | null;
}

interface DiffVersion {
  id: number;
  base_commit_sha: string;
  start_commit_sha: string;
  head_commit_sha: string;
}

interface VersionFile {
  old_path: string;
  new_path: string;
  new_file: boolean;
  deleted_file: boolean;
  renamed_file: boolean;
  diff?: string;
  collapsed?: boolean;
  too_large?: boolean;
}

interface VersionWithFiles extends DiffVersion {
  diffs: VersionFile[];
}

interface RepositoryComparison {
  commit: { id: string } | null;
  compare_timeout?: boolean;
  diffs: VersionFile[];
}

class GitLabReadError extends Error {
  constructor(readonly status: number) {
    super(`GitLab could not load the diff (${status}).`);
  }
}

async function readGitLab(url: string, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(url, { credentials: 'same-origin', redirect: 'error', signal });
  if (!response.ok) throw new GitLabReadError(response.status);
  return response;
}

async function readJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await readGitLab(url, signal)).json() as Promise<T>;
}

function versionMatches(version: DiffVersion, refs: DiffRefs): boolean {
  return version.base_commit_sha === refs.base_sha
    && version.start_commit_sha === refs.start_sha
    && version.head_commit_sha === refs.head_sha;
}

function exactSha(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value);
}

function markdownFiles(files: VersionFile[]): MarkdownFile[] {
  return files.filter(file => (
    typeof file.old_path === 'string' && typeof file.new_path === 'string'
    && /\.md$/i.test(file.deleted_file ? file.old_path : file.new_path)
  )).map(file => ({
    oldPath: file.old_path,
    newPath: file.new_path,
    added: file.new_file === true,
    deleted: file.deleted_file === true,
    renamed: file.renamed_file === true,
    patch: typeof file.diff === 'string' && !file.collapsed && !file.too_large ? file.diff : null,
  }));
}

async function forkProjectPath(apiRoot: string, id: number, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const project = await readJson<{ path_with_namespace?: string }>(`${apiRoot}/projects/${id}`, signal);
    const segments = project.path_with_namespace?.split('/');
    if (segments?.every(segment => segment && segment !== '.' && segment !== '..')) {
      return segments.map(segment => encodeURIComponent(segment)).join('/');
    }
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  return undefined;
}

export async function loadMarkdownReview(
  url: URL,
  signal?: AbortSignal,
  relativeUrlRoot = '',
): Promise<MarkdownReview> {
  const root = relativeUrlRoot.replace(/\/$/, '');
  const path = url.pathname.slice(root.length);
  const match = /^\/(.+)\/-\/merge_requests\/([1-9]\d*)(?:\/diffs)?\/?$/.exec(path);
  if (url.protocol !== 'https:' || !match || (root && (
    !root.startsWith('/') || root.startsWith('//') || !url.pathname.startsWith(`${root}/`)
  ))) {
    throw new Error('This page is not a supported GitLab merge request.');
  }

  const params = url.searchParams;
  if (['start_sha', 'commit_id', 'sha', 'diff_head', 'only_context_commits'].some(key => params.has(key))
    || ['w', 'ignore_whitespace_change'].some(key => ['1', 'true'].includes(params.get(key) ?? ''))) {
    throw new Error('Markdown view requires the full merge request diff.');
  }

  const apiRoot = `${url.origin}${root}/api/v4`;
  const projectPath = encodeURIComponent(decodeURIComponent(match[1]));
  const mrEndpoint = `${apiRoot}/projects/${projectPath}/merge_requests/${match[2]}`;
  const [mr, versions] = await Promise.all([
    readJson<MergeRequest>(mrEndpoint, signal),
    readJson<DiffVersion[]>(`${mrEndpoint}/versions`, signal),
  ]);
  const refs = mr.diff_refs;
  if (!refs || ![refs.base_sha, refs.start_sha, refs.head_sha].every(exactSha)
    || !Number.isSafeInteger(mr.target_project_id) || mr.target_project_id < 1
    || !Array.isArray(versions)) {
    throw new Error('GitLab has not prepared this merge request diff.');
  }
  const version = versions.filter(item => Number.isSafeInteger(item.id) && item.id > 0
    && versionMatches(item, refs)).sort((first, second) => second.id - first.id)[0];
  if (!version || (params.has('diff_id') && params.get('diff_id') !== String(version.id))) {
    throw new Error('Markdown view is available for the latest diff version.');
  }

  const details = await readJson<VersionWithFiles>(`${mrEndpoint}/versions/${version.id}`, signal);
  if (details.id !== version.id || !versionMatches(details, refs) || !Array.isArray(details.diffs)) {
    throw new Error('GitLab returned a different diff version.');
  }
  const files = markdownFiles(details.diffs);
  const sourceProjectId = Number.isSafeInteger(mr.source_project_id) && (mr.source_project_id ?? 0) > 0
    ? mr.source_project_id : null;
  const targetProjectUrl = `${url.origin}${root}/${match[1]}`;
  let sourceProjectUrl = targetProjectUrl;
  if (sourceProjectId && sourceProjectId !== mr.target_project_id && files.some(file => !file.deleted && file.patch !== null)) {
    const forkPath = await forkProjectPath(apiRoot, sourceProjectId, signal);
    sourceProjectUrl = forkPath ? `${url.origin}${root}/${forkPath}` : '';
  }
  return {
    versionId: version.id,
    baseSha: refs.base_sha,
    startSha: refs.start_sha,
    headSha: refs.head_sha,
    apiRoot,
    targetProjectId: mr.target_project_id,
    sourceProjectId,
    targetProjectUrl,
    sourceProjectUrl,
    files,
  };
}

export async function loadNativeMarkdownReview(
  review: MarkdownReview,
  refs: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<MarkdownReview> {
  const { base_sha: baseSha, start_sha: startSha, head_sha: headSha } = refs;
  if (!exactSha(baseSha) || !exactSha(startSha) || !exactSha(headSha)) {
    throw new Error('GitLab did not expose exact commits for this view.');
  }
  if (baseSha === review.baseSha && startSha === review.startSha && headSha === review.headSha) return review;

  // GitLab's synthetic merge ref and its comparison base are both stored in the target repository.
  const query = new URLSearchParams({ from: baseSha, to: headSha, straight: 'true' });
  const endpoint = `${review.apiRoot}/projects/${review.targetProjectId}/repository/compare?${query}`;
  const comparison = await readJson<RepositoryComparison>(endpoint, signal);
  if (comparison.compare_timeout || comparison.commit?.id !== headSha || !Array.isArray(comparison.diffs)) {
    throw new Error('GitLab did not return a complete comparison for this view.');
  }
  return {
    ...review,
    baseSha,
    startSha,
    headSha,
    files: markdownFiles(comparison.diffs),
    sourceProjectId: review.targetProjectId,
    sourceProjectUrl: review.targetProjectUrl,
  };
}

async function readBlob(
  apiRoot: string,
  projectId: number,
  path: string,
  sha: string,
  signal?: AbortSignal,
): Promise<string> {
  const endpoint = `${apiRoot}/projects/${projectId}/repository/files/${encodeURIComponent(path)}/raw`;
  const response = await readGitLab(`${endpoint}?ref=${encodeURIComponent(sha)}`, signal);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
}

async function readHead(
  review: MarkdownReview,
  path: string,
  signal?: AbortSignal,
): Promise<{ source: string; projectUrl?: string; projectId: number }> {
  if (review.sourceProjectId && review.sourceProjectId !== review.targetProjectId) {
    try {
      const source = await readBlob(review.apiRoot, review.sourceProjectId, path, review.headSha, signal);
      return { source, projectUrl: review.sourceProjectUrl, projectId: review.sourceProjectId };
    } catch (error) {
      if (!(error instanceof GitLabReadError) || ![403, 404].includes(error.status)) throw error;
    }
  }
  // The target may still retain the exact head commit after a fork becomes unavailable.
  const source = await readBlob(review.apiRoot, review.targetProjectId, path, review.headSha, signal);
  return { source, projectUrl: review.targetProjectUrl, projectId: review.targetProjectId };
}

export async function loadMarkdownFile(
  review: MarkdownReview,
  file: MarkdownFile,
  signal?: AbortSignal,
): Promise<MarkdownRow[]> {
  if (file.patch === null) throw new Error('GitLab did not include a complete patch for this file.');
  const [oldSource, head] = await Promise.all([
    file.added ? '' : readBlob(review.apiRoot, review.targetProjectId, file.oldPath, review.baseSha, signal),
    file.deleted ? { source: '', projectUrl: undefined, projectId: undefined } : readHead(review, file.newPath, signal),
  ]);
  const instanceUrl = review.apiRoot.slice(0, -'/api/v4'.length);
  return buildMarkdownRows(oldSource, head.source, file.patch, {
    old: { instanceUrl, projectUrl: review.targetProjectUrl, projectId: review.targetProjectId,
      path: file.oldPath, sha: review.baseSha },
    current: { instanceUrl, projectUrl: head.projectUrl, projectId: head.projectId,
      path: file.newPath, sha: review.headSha },
  });
}

export interface GitLabAssetScope {
  instanceUrl: string;
  projectUrl?: string;
  projectId?: number;
  sha: string;
}

interface LinkContext extends GitLabAssetScope {
  path: string;
}

interface RenderEnvironment {
  links?: LinkContext;
  media?: 'compare' | 'display';
}

interface RenderedBlock extends MarkdownBlock {
  comparisonHtml: string;
  inlineItems?: RenderedBlock[];
}

type MediaKind = 'image' | 'video' | 'audio';
interface MediaSource {
  url: URL;
  fallback?: URL;
  load: 'same-origin' | 'opt-in';
  kind: MediaKind;
}

const imageExtensions = new Set(['png', 'apng', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp']);
const videoExtensions = new Set(['mp4', 'm4v', 'webm', 'ogv']);
const audioExtensions = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac']);
const uploadSuffix = /^[a-f0-9]{32}\/[^/]+$/;
const dangerousPathEscapes = /%(?:00|2e|2f|5c)/i;
const unsafeMediaCharacters = /[\\\u0000-\u001f\u007f]/;

function safeGitLabPath(path: string): boolean {
  try {
    return path.slice(1).split('/').every(segment => {
      const decoded = decodeURIComponent(segment);
      return decoded && decoded !== '.' && decoded !== '..' && !decoded.includes('/')
        && !unsafeMediaCharacters.test(decoded) && !/%[0-9a-f]{2}/i.test(decoded);
    });
  } catch {
    return false;
  }
}

function projectPath(scope: GitLabAssetScope, instance: URL): string | undefined {
  if (!scope.projectUrl || !URL.canParse(scope.projectUrl)) return undefined;
  const project = new URL(scope.projectUrl);
  if (project.origin === instance.origin && project.pathname.startsWith(`${instance.pathname.replace(/\/$/, '')}/`)) {
    return project.pathname.replace(/\/$/, '');
  }
  return undefined;
}

export function isGitLabAssetUrl(url: URL, scope: GitLabAssetScope): boolean {
  if (!URL.canParse(scope.instanceUrl)) return false;
  const instance = new URL(scope.instanceUrl);
  if (url.protocol !== 'https:' || url.origin !== instance.origin || url.username || url.password
    || url.search || url.hash || !safeGitLabPath(url.pathname)) return false;

  const root = instance.pathname.replace(/\/$/, '');
  const project = projectPath(scope, instance);
  if (project && exactSha(scope.sha) && url.pathname.startsWith(`${project}/-/raw/${scope.sha}/`)) return true;

  const uploadPrefixes: string[] = [];
  const projectId = scope.projectId;
  if (projectId && Number.isSafeInteger(projectId) && projectId > 0) {
    uploadPrefixes.push(`${root}/-/project/${projectId}/uploads/`);
  }
  if (project) uploadPrefixes.push(`${project}/uploads/`);
  return uploadPrefixes.some(prefix => url.pathname.startsWith(prefix)
    && uploadSuffix.test(url.pathname.slice(prefix.length)));
}

function mediaKind(url: URL): MediaKind | undefined {
  const filename = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1].toLowerCase();
  if (!extension) return undefined;
  if (imageExtensions.has(extension)) return 'image';
  if (videoExtensions.has(extension)) return 'video';
  if (audioExtensions.has(extension)) return 'audio';
  return undefined;
}

function resolveGitLabMedia(url: URL, scope: GitLabAssetScope): URL | undefined {
  const project = projectPath(scope, new URL(scope.instanceUrl));
  const blobPrefix = project ? `${project}/-/blob/${scope.sha}/` : undefined;
  if (blobPrefix && url.pathname.startsWith(blobPrefix)) {
    url.pathname = `${project}/-/raw/${scope.sha}/${url.pathname.slice(blobPrefix.length)}`;
  }
  return isGitLabAssetUrl(url, scope) ? url : undefined;
}

function mediaSource(href: string, context?: LinkContext): MediaSource | undefined {
  try {
    if (!href || unsafeMediaCharacters.test(href) || href.startsWith('///')) return undefined;
    const instance = context ? new URL(context.instanceUrl) : undefined;
    let url: URL | undefined;
    let fallback: URL | undefined;
    let load: MediaSource['load'] = 'same-origin';
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) {
      const absolute = new URL(href, 'https://repo.invalid');
      if (absolute.protocol !== 'https:' || absolute.username || absolute.password) return undefined;
      if (context && absolute.origin === instance?.origin) {
        if (dangerousPathEscapes.test(href.split(/[?#]/, 1)[0])) return undefined;
        url = resolveGitLabMedia(absolute, context);
      } else {
        url = absolute;
        load = 'opt-in';
      }
    } else if (context && instance) {
      if (dangerousPathEscapes.test(href.split(/[?#]/, 1)[0])) return undefined;
      const project = projectPath(context, instance);
      const bareUpload = /^\/uploads\/([a-f0-9]{32}\/[^/?#]+)$/.exec(href);
      if (bareUpload && context.projectId) {
        const root = context.instanceUrl.replace(/\/$/, '');
        url = resolveGitLabMedia(new URL(`${root}/-/project/${context.projectId}/uploads/${bareUpload[1]}`), context);
        if (project) fallback = resolveGitLabMedia(new URL(`${project}/uploads/${bareUpload[1]}`, instance), context);
      } else if (href.startsWith('/') && (/\/-\/(?:raw|blob|project)\//.test(href)
        || /\/uploads\/[a-f0-9]{32}\/[^/?#]+$/.test(href))) {
        url = resolveGitLabMedia(new URL(href, instance), context);
      } else if (project) {
        const file = context.path.split('/').map(segment => encodeURIComponent(segment)).join('/');
        const resolved = new URL(href, `https://repo.invalid/${file}`);
        if (resolved.origin !== 'https://repo.invalid') return undefined;
        url = resolveGitLabMedia(new URL(`${project}/-/raw/${context.sha}${resolved.pathname}`, instance), context);
      }
    }
    if (!url) return undefined;
    const kind = mediaKind(url);
    return kind ? { url, fallback, load, kind } : undefined;
  } catch {
    return undefined;
  }
}

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('go', go);
hljs.registerLanguage('python', python);
hljs.registerLanguage('sql', sql);

const codeLanguages = new Map([
  ['bash', 'bash'], ['sh', 'bash'], ['zsh', 'bash'], ['shell', 'bash'],
  ['go', 'go'], ['golang', 'go'],
  ['py', 'python'], ['py3', 'python'], ['python', 'python'], ['python3', 'python'],
  ['sql', 'sql'], ['postgresql', 'sql'], ['mysql', 'sql'], ['sqlite', 'sql'],
]);

const markdown: MarkdownIt = new MarkdownIt({
  html: false,
  linkify: true,
});

function highlightCode(code: string, label: string): string | undefined {
  const language = codeLanguages.get(label.toLowerCase());
  if (!language || code.length > 64 * 1024) return undefined;
  try {
    const result = hljs.highlight(code, { language, ignoreIllegals: true });
    return result.errorRaised ? undefined : result.value;
  } catch {
    return undefined;
  }
}

function balancedCodeLines(html: string): string[] {
  const activeSpans: string[] = [];
  return html.split('\n').map(line => {
    const opening = activeSpans.join('');
    for (const [tag] of line.matchAll(/<span class="[^"]+">|<\/span>/g)) {
      if (tag === '</span>') activeSpans.pop();
      else activeSpans.push(tag);
    }
    return opening + line + '</span>'.repeat(activeSpans.length);
  });
}

const renderFence = markdown.renderer.rules.fence!;
const renderIndentedCode = markdown.renderer.rules.code_block!;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => tokens[index].meta?.listingHtml
  ?? renderFence(tokens, index, options, env, renderer);
markdown.renderer.rules.code_block = (tokens, index, options, env, renderer) => tokens[index].meta?.listingHtml
  ?? renderIndentedCode(tokens, index, options, env, renderer);

markdown.core.ruler.before('inline', 'gmr_task_list_markers', ({ tokens }) => {
  for (let index = 0; index + 2 < tokens.length; index++) {
    const item = tokens[index];
    const paragraph = tokens[index + 1];
    const inline = tokens[index + 2];
    if (item.type !== 'list_item_open' || paragraph.type !== 'paragraph_open' || inline.type !== 'inline') continue;
    const marker = /^\[([ xX])\](?=[ \t\n]|$)/.exec(inline.content);
    if (!marker) continue;
    item.attrJoin('class', 'task-list-item');
    inline.content = inline.content.slice(marker[0].length).replace(/^[ \t]+/, '');
    inline.meta = { taskChecked: marker[1] !== ' ' };
  }
});

markdown.core.ruler.after('inline', 'gmr_task_list_checkboxes', state => {
  for (const token of state.tokens) {
    if (token.type !== 'inline' || typeof token.meta?.taskChecked !== 'boolean') continue;
    const checkbox = new state.Token('gmr_task_checkbox', '', 0);
    checkbox.meta = { checked: token.meta.taskChecked };
    token.children?.unshift(checkbox);
  }
});

markdown.renderer.rules.gmr_task_checkbox = (tokens, index) => {
  const checked = tokens[index].meta.checked ? ' checked' : '';
  return `<input type="checkbox" class="task-list-item-checkbox" aria-label="Task" disabled${checked}> `;
};

function mediaAttributes(source: MediaSource, alt: string): [string, string][] {
  const attributes: [string, string][] = [
    ['data-gmr-media', source.kind], ['data-gmr-media-src', source.url.href],
    ['data-gmr-media-load', source.load], ['data-gmr-media-alt', alt],
  ];
  if (source.fallback) attributes.push(['data-gmr-media-fallback-src', source.fallback.href]);
  return attributes;
}

markdown.renderer.rules.image = (tokens, index, _options, env: RenderEnvironment) => {
  const token = tokens[index];
  const href = token.attrGet('src') ?? '';
  const source = env.media === 'display' ? mediaSource(href, env.links) : undefined;
  const alt = token.content || (source?.kind === 'video' ? 'Video' : source?.kind === 'audio' ? 'Audio' : 'Image');
  const attributes = source ? mediaAttributes(source, alt) : [];
  if (env.media === 'compare') attributes.push(['data-gmr-media-authored', href]);
  const markers = attributes.map(([name, value]) => ` ${name}="${markdown.utils.escapeHtml(value)}"`).join('');
  return `<span class="gmr-image-alt"${markers}>${markdown.utils.escapeHtml(alt)}</span>`;
};

function markStandaloneMediaLinks(tokens: Token[]): void {
  for (let index = 1; index < tokens.length; index++) {
    const inline = tokens[index];
    if (inline.type !== 'inline' || tokens[index - 1].type !== 'paragraph_open') continue;
    const children = inline.children?.filter(token => token.type !== 'text' || token.content.trim());
    const opening = children?.[0];
    if (opening?.type === 'link_open' && children?.at(-1)?.type === 'link_close'
      && !children.slice(1, -1).some(token => ['link_open', 'link_close', 'image'].includes(token.type))) {
      opening.meta = { standaloneMedia: true, label: children.slice(1, -1).map(token => token.content).join('') };
    }
  }
}

const blankLine = /^[ \t]*$/;

function annotateListItems(tokens: Token[], lines: string[], anchors: Map<number, LineAnchor>): MarkdownListItem[] {
  const items: MarkdownListItem[] = [];
  const ownerByLine = new Map<number, MarkdownListItem>();
  const active: ({ item: MarkdownListItem; children: MarkdownListItem[] } | null)[] = [];

  function lastContentLine(startLine: number, endLine: number): number {
    while (endLine > startLine && blankLine.test(lines[endLine - 1])) endLine--;
    return Math.max(startLine, endLine);
  }

  for (const token of tokens) {
    if (token.type === 'list_item_open') {
      if (!token.map) {
        active.push(null);
        continue;
      }
      const [start, mapEnd] = token.map;
      const startLine = start + 1;
      const endLine = lastContentLine(startLine, mapEnd);
      const item: MarkdownListItem = {
        id: String(items.length + 1), startLine, endLine, ownEndLine: endLine, depth: active.length, anchors: [],
      };
      token.attrSet('data-gmr-list-item', item.id);
      items.push(item);
      active.at(-1)?.children.push(item);
      active.push({ item, children: [] });
      for (let line = startLine; line <= endLine; line++) {
        if (anchors.has(line)) ownerByLine.set(line, item);
      }
    } else if (token.type === 'list_item_close') {
      const frame = active.pop();
      if (!frame) continue;
      const { item, children } = frame;
      for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index];
        if (item.ownEndLine > child.endLine) break;
        item.ownEndLine = lastContentLine(item.startLine, child.startLine - 1);
      }
    }
  }
  for (const [line, item] of ownerByLine) {
    const anchor = anchors.get(line);
    if (anchor) item.anchors.push(anchor);
  }
  return items;
}
markdown.renderer.rules.link_open = (tokens, index, options, env: RenderEnvironment, renderer) => {
  const token = tokens[index];
  const href = token.attrGet('href');
  const context = env.links;
  if (href && env.media === 'display' && token.meta?.standaloneMedia) {
    const source = mediaSource(href, context);
    if (source && source.kind !== 'image') {
      for (const [name, value] of mediaAttributes(source, token.meta.label)) token.attrSet(name, value);
      if (href.startsWith('/uploads/')) token.attrSet('href', source.url.href);
    }
  }
  if (href && /^(?:data|blob):/i.test(href)) {
    token.attrs = token.attrs?.filter(([name]) => name !== 'href') ?? null;
  }
  if (href && context && !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(href)) {
    const encodedPath = context.path.split('/').map(segment => encodeURIComponent(segment)).join('/');
    const documentUrl = new URL(`https://repo.invalid/${encodedPath}`);
    const target = new URL(href, documentUrl);
    if (target.origin === documentUrl.origin && context.projectUrl) {
      token.attrSet('href', `${context.projectUrl}/-/blob/${context.sha}${target.pathname}${target.search}${target.hash}`);
    } else {
      token.attrs = token.attrs?.filter(([name]) => name !== 'href') ?? null;
    }
  }
  return renderer.renderToken(tokens, index, options);
};

interface PatchLines {
  oldAnchors: Map<number, LineAnchor>;
  newAnchors: Map<number, LineAnchor>;
  oldToNew: number[];
}

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;
const fileHeader = /^(?:diff --git |index |--- |\+\+\+ |old mode |new mode |new file mode |deleted file mode |similarity index |rename (?:from|to) )/;
const noNewlineMarker = '\\ No newline at end of file';

function sourceLines(source: string): string[] {
  if (!source) return [];
  return (source.endsWith('\n') ? source.slice(0, -1) : source).split('\n');
}

function annotateCodeListings(
  tokens: Token[],
  source: string,
  lines: string[],
  anchors: Map<number, LineAnchor>,
): MarkdownCodeListing[] {
  const listings: MarkdownCodeListing[] = [];
  for (const token of tokens) {
    const fenced = token.type === 'fence';
    if ((!fenced && token.type !== 'code_block') || !token.map) continue;

    const [start, endLine] = token.map;
    const startLine = start + 1;
    const firstBodyLine = startLine + Number(fenced);
    const availableLines = endLine - firstBodyLine + 1;
    const code = token.content;
    let bodyCount = sourceLines(code).length;
    // At EOF a container prefix can be stripped from a real final blank body line without leaving a newline.
    if (fenced && availableLines === bodyCount + 1 && endLine === lines.length && !source.endsWith('\n')
      && !lines[endLine - 1].trimEnd().endsWith(token.markup)) bodyCount++;
    if (bodyCount > availableLines || availableLines - bodyCount > Number(fenced)) continue;

    const label = fenced ? markdown.utils.unescapeAll(token.info).trim().split(/\s+/, 1)[0] : '';
    const highlighted = highlightCode(code, label);
    const formattedLines = balancedCodeLines(highlighted ?? markdown.utils.escapeHtml(code));
    const id = String(listings.length + 1);
    const body: MarkdownCodeLine[] = [];
    let renderedBody = '';
    for (let index = 0; index < bodyCount; index++) {
      const line = firstBodyLine + index;
      const lineId = `${id}:${index + 1}`;
      const html = formattedLines[index];
      body.push({ id: lineId, line, html, anchor: anchors.get(line) });
      renderedBody += `<span data-gmr-code-line="${lineId}">${html}</span>`;
      if (index < formattedLines.length - 1) renderedBody += '\n';
    }
    const classes = label ? `${highlighted === undefined ? '' : 'hljs '}language-${markdown.utils.escapeHtml(label)}` : '';
    const classAttribute = classes ? ` class="${classes}"` : '';
    token.meta = { listingHtml: `<pre data-gmr-code-listing="${id}"><code${classAttribute}>${renderedBody}</code></pre>\n` };
    listings.push({ id, startLine, endLine, lines: body });
  }
  return listings;
}

interface ProseLine {
  tokens: Token[];
  nextBreak?: Token;
}

const reopenableProseTags = new Set(['em', 'strong', 's']);

function splitProseLines(inline: Token, lineCount: number): ProseLine[] | undefined {
  if (!inline.children || inline.content.split('\n').length !== lineCount) return undefined;
  const active: Token[] = [];
  const result: ProseLine[] = [];
  let line: ProseLine = { tokens: [] };

  for (const token of inline.children) {
    if (token.type === 'softbreak' || token.type === 'hardbreak') {
      if (active.some(opening => !reopenableProseTags.has(opening.tag))) return undefined;
      for (let index = active.length - 1; index >= 0; index--) {
        const opening = active[index];
        line.tokens.push(new Token(opening.type.replace(/_open$/, '_close'), opening.tag, -1));
      }
      line.nextBreak = token;
      result.push(line);
      line = { tokens: [...active] };
      continue;
    }
    if (token.nesting === 1) active.push(token);
    if (token.nesting === -1 && active.pop()?.tag !== token.tag) return undefined;
    line.tokens.push(token);
  }
  result.push(line);
  return active.length === 0 && result.length === lineCount ? result : undefined;
}

function annotateSourceRows(tokens: Token[], anchors: Map<number, LineAnchor>) {
  const rows: MarkdownSourceRow[] = [];
  const barriers: number[] = [];

  function addRow(kind: MarkdownSourceRow['kind'], line: number, element: Token): void {
    const id = `${kind}:${rows.length + 1}`;
    element.attrSet('data-gmr-source-row', id);
    rows.push({ id, line, kind, anchor: anchors.get(line) });
  }

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token.map) continue;
    const [start, end] = token.map;
    if (token.type === 'table_open') {
      barriers.push(start + 2);
    } else if (token.type === 'tr_open' && end === start + 1) {
      addRow('table', start + 1, token);
    } else if (token.type === 'paragraph_open' && end > start + 1) {
      const inline = tokens[index + 1];
      if (inline?.type !== 'inline' || inline.map?.[0] !== start || inline.map[1] !== end) continue;
      const lines = splitProseLines(inline, end - start);
      if (!lines) continue;

      const projected: Token[] = [];
      lines.forEach((line, offset) => {
        const opening = new Token('gmr_source_row_open', 'span', 1);
        addRow('prose', start + offset + 1, opening);
        projected.push(opening);
        for (const token of line.tokens) projected.push(token);
        projected.push(new Token('gmr_source_row_close', 'span', -1));
        if (line.nextBreak) projected.push(line.nextBreak);
      });
      inline.children = projected;
    }
  }
  return { rows, barriers };
}

function readPatch(oldLines: string[], newLines: string[], patch: string): PatchLines {
  const oldAnchors = new Map<number, LineAnchor>();
  const newAnchors = new Map<number, LineAnchor>();
  const oldToNew: number[] = [];
  let oldIndex = 0;
  let newIndex = 0;

  function invalidPatch(): never {
    throw new Error('GitLab’s patch does not match the Markdown file revisions.');
  }

  function matchContext(text: string): void {
    if (oldLines[oldIndex] !== text || newLines[newIndex] !== text) invalidPatch();
    oldToNew[oldIndex + 1] = newIndex + 1;
    oldIndex++;
    newIndex++;
  }

  function matchGap(oldEnd: number, newEnd: number): void {
    if (oldEnd < oldIndex || newEnd < newIndex || oldEnd > oldLines.length
      || newEnd > newLines.length || oldEnd - oldIndex !== newEnd - newIndex) invalidPatch();
    while (oldIndex < oldEnd) matchContext(oldLines[oldIndex]);
  }

  const lines = sourceLines(patch);
  let patchIndex = 0;
  while (patchIndex < lines.length && fileHeader.test(lines[patchIndex])) patchIndex++;

  while (patchIndex < lines.length) {
    const header = hunkHeader.exec(lines[patchIndex++]);
    if (!header) invalidPatch();
    const oldStart = Number(header[1]);
    const newStart = Number(header[3]);
    const oldCount = Number(header[2] ?? 1);
    const newCount = Number(header[4] ?? 1);
    matchGap(oldStart - Number(oldCount !== 0), newStart - Number(newCount !== 0));
    const oldEnd = oldIndex + oldCount;
    const newEnd = newIndex + newCount;
    if (oldEnd > oldLines.length || newEnd > newLines.length) invalidPatch();

    while (oldIndex < oldEnd || newIndex < newEnd) {
      const line = lines[patchIndex++];
      if (line === noNewlineMarker) continue;
      if (!line) invalidPatch();
      const text = line.slice(1);
      switch (line[0]) {
        case ' ':
          if (oldIndex >= oldEnd || newIndex >= newEnd) invalidPatch();
          matchContext(text);
          break;
        case '-':
          if (oldIndex >= oldEnd || oldLines[oldIndex] !== text) invalidPatch();
          oldIndex++;
          oldAnchors.set(oldIndex, { side: 'old', line: oldIndex, text });
          break;
        case '+':
          if (newIndex >= newEnd || newLines[newIndex] !== text) invalidPatch();
          newIndex++;
          newAnchors.set(newIndex, { side: 'new', line: newIndex, text });
          break;
        default:
          invalidPatch();
      }
    }
    if (lines[patchIndex] === noNewlineMarker) patchIndex++;
  }
  matchGap(oldLines.length, newLines.length);
  return { oldAnchors, newAnchors, oldToNew };
}

function renderInlineListItems(
  group: Token[], items: MarkdownListItem[], start: number, changed: LineAnchor[],
  env: RenderEnvironment, links?: LinkContext,
): RenderedBlock[] | undefined {
  const first = group[0];
  const last = group[group.length - 1];
  if (first.type !== 'bullet_list_open' || changed.some(anchor => anchor.line > start + items.length)
    || !items.every((item, index) => item.depth === 0 && item.startLine === start + index + 1
      && item.startLine === item.endLine)) return undefined;

  const result: RenderedBlock[] = [];
  let tokenIndex = 1;
  for (const item of items) {
    const itemStart = tokenIndex;
    while (tokenIndex < group.length && group[tokenIndex].type !== 'list_item_close') tokenIndex++;
    if (group[itemStart].type !== 'list_item_open' || tokenIndex >= group.length) return undefined;
    const tokens = [first, ...group.slice(itemStart, ++tokenIndex), last];
    const comparisonHtml = markdown.renderer.render(tokens, markdown.options, { ...env, media: 'compare' })
      .replace(`data-gmr-list-item="${item.id}"`, 'data-gmr-list-item="1"');
    const html = markdown.renderer.render(tokens, markdown.options, { ...env, links, media: 'display' });
    result.push({ ...item, html, comparisonHtml, listItems: [item] });
  }
  return result;
}

function renderBlocks(
  source: string,
  lines: string[],
  anchors: Map<number, LineAnchor>,
  links?: LinkContext,
): RenderedBlock[] {
  const env = {};
  const tokens = markdown.parse(source.replace(/^\uFEFF/, ''), env);
  const blocks: RenderedBlock[] = [];
  let nextLine = 1;

  function renderUnmappedChanges(endLine: number): void {
    while (nextLine <= endLine) {
      const firstAnchor = anchors.get(nextLine);
      if (!firstAnchor) {
        nextLine++;
        continue;
      }

      const startLine = nextLine;
      const blank = blankLine.test(firstAnchor.text);
      const changed = [firstAnchor];
      for (nextLine++; nextLine <= endLine; nextLine++) {
        const anchor = anchors.get(nextLine);
        if (!anchor || blankLine.test(anchor.text) !== blank) break;
        changed.push(anchor);
      }
      const text = lines.slice(startLine - 1, nextLine - 1).join('\n');
      const html = blank ? '' : `<pre><code>${markdown.utils.escapeHtml(text)}\n</code></pre>`;
      blocks.push({
        html,
        comparisonHtml: html,
        startLine,
        endLine: nextLine - 1,
        anchors: changed,
        blank,
      });
    }
  }

  for (let index = 0; index < tokens.length;) {
    const token = tokens[index];
    let end = index + 1;
    for (let depth = token.nesting; depth > 0 && end < tokens.length; end++) {
      depth += tokens[end].nesting;
    }
    const group = tokens.slice(index, end);
    const listItems = annotateListItems(group, lines, anchors);
    const codeListings = annotateCodeListings(group, source, lines, anchors);
    const hasLinksOrMedia = group.some(child => child.children?.some(inline => inline.type === 'link_open' || inline.type === 'image'));
    if (hasLinksOrMedia) markStandaloneMediaLinks(group);
    const { rows, barriers } = annotateSourceRows(group, anchors);
    const comparisonHtml = markdown.renderer.render(group, markdown.options, { ...env, media: 'compare' });
    index = end;
    if (!token.map || !comparisonHtml) continue;
    const html = hasLinksOrMedia
      ? markdown.renderer.render(group, markdown.options, { ...env, links, media: 'display' }) : comparisonHtml;

    const [start, endLine] = token.map;
    const startLine = start + 1;
    renderUnmappedChanges(startLine - 1);
    const changed: LineAnchor[] = [];
    for (let line = startLine; line <= endLine; line++) {
      const anchor = anchors.get(line);
      if (anchor) changed.push(anchor);
    }
    blocks.push({
      html, comparisonHtml, startLine, endLine, anchors: changed,
      listItems: listItems.length ? listItems : undefined,
      codeListings: codeListings.length ? codeListings : undefined,
      sourceRows: rows.length ? rows : undefined,
      sourceRowBarriers: barriers.length ? barriers : undefined,
      inlineItems: html.includes('data-gmr-media=') ? undefined
        : renderInlineListItems(group, listItems, start, changed, env, links),
    });
    nextLine = endLine + 1;
  }
  renderUnmappedChanges(lines.length);
  return blocks;
}

function alignBlocks(old: RenderedBlock[], current: RenderedBlock[], oldToNew: number[]): MarkdownRow[] {
  const byCurrentLine: number[] = [];
  current.forEach((block, index) => {
    for (let line = block.startLine; line <= block.endLine; line++) byCurrentLine[line] = index;
  });

  const rows: MarkdownRow[] = [];
  let oldIndex = 0;
  let currentIndex = 0;

  function emitPending(oldStop: number, currentStop: number): void {
    while (oldIndex < oldStop || currentIndex < currentStop) {
      rows.push({
        kind: 'change',
        old: oldIndex < oldStop ? old[oldIndex++] : null,
        current: currentIndex < currentStop ? current[currentIndex++] : null,
      });
    }
  }

  for (let index = 0; index < old.length; index++) {
    const block = old[index];
    const overlap = new Map<number, number>();
    for (let line = block.startLine; line <= block.endLine; line++) {
      const match = byCurrentLine[oldToNew[line]];
      if (match >= currentIndex) overlap.set(match, (overlap.get(match) ?? 0) + 1);
    }
    let bestIndex = -1;
    let bestOverlap = 0;
    for (const [candidate, count] of overlap) {
      if (count > bestOverlap) {
        bestOverlap = count;
        bestIndex = candidate;
      }
    }
    if (bestIndex < 0) continue;

    emitPending(index, bestIndex);
    const paired = current[bestIndex];
    const kind = block.anchors.length === 0 && paired.anchors.length === 0
      && block.endLine - block.startLine + 1 === bestOverlap
      && paired.endLine - paired.startLine + 1 === bestOverlap
      && block.comparisonHtml === paired.comparisonHtml ? 'context' : 'change';
    const row: MarkdownRow = { kind, old: block, current: paired };
    if (kind === 'change' && block.inlineItems && paired.inlineItems) {
      row.inlineList = alignBlocks(block.inlineItems, paired.inlineItems, oldToNew);
    }
    rows.push(row);
    oldIndex++;
    currentIndex++;
  }

  emitPending(old.length, current.length);
  return rows;
}

export function buildMarkdownRows(
  oldSource: string,
  newSource: string,
  patch: string,
  links?: { old: LinkContext; current: LinkContext },
): MarkdownRow[] {
  const oldText = oldSource.replace(/\r\n/g, '\n');
  const newText = newSource.replace(/\r\n/g, '\n');
  const diff = patch.replace(/\r\n/g, '\n');
  if (oldText.includes('\r') || newText.includes('\r') || (!diff && oldText !== newText)) {
    throw new Error('GitLab’s patch does not match the Markdown file revisions.');
  }
  const oldLines = sourceLines(oldText);
  const newLines = sourceLines(newText);
  const { oldAnchors, newAnchors, oldToNew } = readPatch(oldLines, newLines, diff);
  return alignBlocks(
    renderBlocks(oldText, oldLines, oldAnchors, links?.old),
    renderBlocks(newText, newLines, newAnchors, links?.current),
    oldToNew,
  );
}
