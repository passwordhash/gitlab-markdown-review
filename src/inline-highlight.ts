interface TextRange {
  start: number;
  end: number;
}

interface TextToken extends TextRange {
  text: string;
}

const word = /[\p{L}\p{M}\p{N}_]/u;
const maxLineLength = 4000;
const maxTokens = 160;

function tokenize(text: string): TextToken[] {
  return Array.from(text.matchAll(/[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu),
    match => ({ text: match[0], start: match.index, end: match.index + match[0].length }));
}

function unmatchedRanges(tokens: TextToken[], matched: Set<number>): TextRange[] {
  const ranges: TextRange[] = [];
  let lastChanged = -1;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (matched.has(index) || !token.text.trim()) continue;
    const previous = ranges.at(-1);
    if (previous && tokens.slice(lastChanged + 1, index).every(part => !part.text.trim())) {
      previous.end = token.end;
    } else {
      ranges.push({ start: token.start, end: token.end });
    }
    lastChanged = index;
  }
  return ranges;
}

function changes(oldText: string, newText: string): [TextRange[], TextRange[]] | undefined {
  if (oldText === newText || Math.max(oldText.length, newText.length) > maxLineLength) return;
  const old = tokenize(oldText);
  const current = tokenize(newText);
  if (Math.max(old.length, current.length) > maxTokens) return;

  const lengths = Array.from({ length: old.length + 1 }, () => new Uint16Array(current.length + 1));
  for (let left = old.length - 1; left >= 0; left--) {
    for (let right = current.length - 1; right >= 0; right--) {
      lengths[left][right] = old[left].text === current[right].text ? 1 + lengths[left + 1][right + 1]
        : Math.max(lengths[left + 1][right], lengths[left][right + 1]);
    }
  }

  const oldMatched = new Set<number>();
  const newMatched = new Set<number>();
  let sharedWord = false;
  for (let left = 0, right = 0; left < old.length && right < current.length;) {
    if (old[left].text === current[right].text) {
      sharedWord ||= word.test(old[left].text);
      oldMatched.add(left++);
      newMatched.add(right++);
    } else if (lengths[left + 1][right] > lengths[left][right + 1]) {
      left++;
    } else {
      right++;
    }
  }
  if (sharedWord) return [unmatchedRanges(old, oldMatched), unmatchedRanges(current, newMatched)];
}

function markText(root: HTMLElement, ranges: TextRange[], change: 'removed' | 'added') {
  if (!ranges.length) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  let offset = 0;
  for (let node of nodes) {
    const end = offset + node.length;
    for (const range of ranges) {
      if (range.end <= offset) continue;
      if (range.start >= end) break;
      const from = Math.max(range.start, offset);
      const to = Math.min(range.end, end);
      const fragment = node.splitText(from - offset);
      const remainder = fragment.splitText(to - from);
      const marker = document.createElement('span');
      marker.className = 'gmr-inline-' + change;
      fragment.replaceWith(marker);
      marker.append(fragment);
      node = remainder;
      offset = to;
    }
    offset = end;
  }
}

export function highlightTextChange(old: HTMLElement, current: HTMLElement) {
  const result = changes(old.textContent ?? '', current.textContent ?? '');
  if (!result) return false;
  markText(old, result[0], 'removed');
  markText(current, result[1], 'added');
  return true;
}
