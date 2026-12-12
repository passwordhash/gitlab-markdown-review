# Markdown Review for GitLab™

[![Release v0.3.1](https://img.shields.io/badge/release-v0.3.1-2563eb)](https://github.com/passwordhash/gitlab-markdown-review/releases/tag/v0.3.1) ![Chrome 120+](https://img.shields.io/badge/Chrome-120%2B-4285f4)

Review rendered Markdown diffs in GitLab merge requests. Read changes in Inline or Split and start line or range discussions in GitLab’s own editor.

[Download the ZIP](https://github.com/passwordhash/gitlab-markdown-review/raw/9806ebce0a20856c5324ebc70384808ebeb63df1/gitlab-markdown-review-0.3.1.zip) · [Инструкция на русском](docs/ru.md)

<sub>GITLAB is a trademark of GitLab Inc. in the United States and other countries and regions.</sub>

![Rendered Markdown diff and a comment on lines 12–15 in an example merge request](docs/webstore/screenshots/range-comment-light.png)

## Install

1. Download `gitlab-markdown-review-0.3.1.zip` from [Releases](https://github.com/passwordhash/gitlab-markdown-review/releases) and extract it.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, and choose **Load unpacked**. Select the folder containing `manifest.json`.
3. Open a merge request on GitLab.com or your self-managed HTTPS instance. Click the extension icon, select **Enable on this GitLab**, and approve access to that host.

To update an unpacked installation, extract the new ZIP into the same folder, click **Reload** in `chrome://extensions`, and refresh the merge request.

## Review

- On **Changes**, use **View** or **Compare changes → Markdown view**. With focus on the page outside an editor, press **Ctrl+Shift+M** (physical **Control** on macOS).
- Click **+** beside a changed block and choose the source line if prompted. For a range, drag across line numbers or click a line number and Shift-click another in the same hunk and diff side. Teammates can read and reply in GitLab.
- Read headings, tables, nested lists, task lists, and highlighted SQL, Go, Python, and shell code. The extension renders Markdown locally and uses your existing GitLab session.

## Develop

Use Node.js 20.19+ on the 20.x line, or 22.12+.

```sh
npm ci
npm run package
```

Load `dist/` in Chrome during development. The ZIP is written to `artifacts/`. Run `npm run check`, `npm test`, and `npm run test:browser` for TypeScript, unit tests, and Chromium fixtures.

[Chrome Web Store release guide](docs/webstore/release.md)
