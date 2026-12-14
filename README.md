# Markdown Review for GitLab™

[![Release v0.4.5](https://img.shields.io/badge/release-v0.4.5-2563eb)](https://github.com/passwordhash/gitlab-markdown-review/releases/tag/v0.4.5) ![Chrome 120+](https://img.shields.io/badge/Chrome-120%2B-4285f4)

Review rendered Markdown diffs in GitLab merge requests. Read changes in Inline or Split and start discussions on exact lines or ranges in GitLab’s own editor.

[Download v0.4.5 ZIP](https://github.com/passwordhash/gitlab-markdown-review/releases/download/v0.4.5/gitlab-markdown-review-0.4.5.zip)

[Инструкция на русском](docs/ru.md)

<sub>GITLAB is a trademark of GitLab Inc. in the United States and other countries and regions.</sub>

![Example split Markdown table diff with a native comment on lines 7–8](docs/preview.png)

## Install

1. Download `gitlab-markdown-review-0.4.5.zip` using the link above and extract it.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, and choose **Load unpacked**. Select the folder containing `manifest.json`.
3. Open a merge request on GitLab.com or your self-managed HTTPS instance. Click the extension icon, select **Enable on this GitLab**, and approve access to that host.

To update an unpacked installation, extract the new ZIP into the same folder, click **Reload** in `chrome://extensions`, and refresh the merge request.

## Review

- On **Changes**, use **View** or **Compare changes → Markdown view**. With focus on the page outside an editor, press **Ctrl+Shift+M** (physical **Control** on macOS).
- Hover a changed row or focus its number to reveal **+**. Code and table rows have individual source numbers. Multiline paragraphs, quotes, and list items also show controls beside each row when they map cleanly to the source. Grouped text and commentable lines without their own row use a source-line chooser when needed.
- Drag in the left gutter or Shift-click line numbers to select a range within one visible hunk on the same side. Existing discussions stay in GitLab.
- Use **Raw** for code fence markers, language labels, table separators, ranges crossing a table separator, collapsed context, and other lines without a Markdown gutter control. With Markdown selected, a file temporarily stays in Raw while it has several open comment editors or an editor on a hidden line. The Markdown view returns when the remaining editor can be shown with its rendered row or all editors close.
- Read headings, tables, nested lists, task lists, and local syntax highlighting for SQL, Go, Python, and shell. The extension uses your existing GitLab session.

## Change highlights

In Inline and Split, fully added rows are green and fully removed rows are red across the diff column, including the line number and list marker. For edits within a matched row, only the changed text is tinted. Unchanged siblings in simple bullet lists appear once in Inline.

![Full-width highlights on changed list items and word highlights on a changed paragraph in Inline](docs/inline-highlights.png)

## Media previews

Use `![caption](path)` for media in the Markdown diff. Standalone links to supported audio and video files also get a control for opening an inline player. Repository-relative files use the exact before or after commit.

- Repository and GitLab attachment images load near the viewport. External HTTPS images and all audio and video load only when you click their **Load** button. Playback starts from the player controls.
- Images support PNG, APNG, JPEG, GIF, WebP, AVIF, and BMP. Video supports MP4, M4V, WebM, and OGV. Audio supports MP3, M4A, AAC, WAV, OGG, OGA, Opus, and FLAC.
- Previews require a supported media content type. The limit is 16 MiB per image and 64 MiB per audio or video file. External hosts must also allow cross-origin requests. If a preview is unavailable, its caption or alt text remains and **Open original** is offered when possible.
- HTML from the repository appears as text and Mermaid appears as code.

## Develop

Use Node.js 20.19+ on the 20.x line, or 22.12+.

```sh
npm ci
npm run package
```

Load `dist/` in Chrome during development. The ZIP is written to `artifacts/`. Run `npm run check`, `npm test`, and `npm run test:browser` for TypeScript, unit tests, and Chromium fixtures.

[Chrome Web Store release guide](docs/webstore/release.md)
