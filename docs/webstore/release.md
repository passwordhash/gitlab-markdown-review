# Публикация в Chrome Web Store

## Подготовка ZIP

После `npm ci` выполните `npm run release`. Команда проверяет TypeScript и модульные тесты, собирает текущую версию и записывает ZIP в `artifacts/webstore/`. Если передать новый номер через `npm run release -- <версия>`, команда обновит его в метаданных проекта и манифесте. При ошибке сборки или упаковки исходные номера версии восстанавливаются.

Запуск с `--dry-run` проверяет версию и выводит план без записи. Перед выпуском изменений интерфейса запустите `npm run test:browser`.

## Первый выпуск

1. Зарегистрируйте аккаунт издателя Chrome Web Store, оплатите разовый сбор и подтвердите контактный email. Откройте **Developer Dashboard**. [Аккаунт издателя](https://developer.chrome.com/docs/webstore/register) · [Настройка аккаунта](https://developer.chrome.com/docs/webstore/set-up-account)
2. Разместите [политику конфиденциальности](privacy.html) на общедоступном HTTPS-адресе. Откройте адрес в приватном окне и укажите его в **Privacy practices**. [Требования к политике](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
3. Нажмите **New item** и загрузите ZIP из `artifacts/webstore/`. Заполните **Store listing** и **Privacy practices** текстом ниже. Иконка PNG 128×128 уже в ZIP. Загрузите [скриншот диффа](screenshots/markdown-diff-dark.png) и [скриншот комментария к диапазону](screenshots/range-comment-light.png) отдельно. [Публикация](https://developer.chrome.com/docs/webstore/publish) · [Требования к изображениям](https://developer.chrome.com/docs/webstore/images)
4. В **Distribution** выберите **Unlisted**. Любой, у кого есть ссылка, сможет установить расширение, если это разрешено политикой его браузера. Отправьте карточку на проверку. После публикации поделитесь ссылкой Chrome Web Store. [Видимость](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution#setting-the-visibility)
5. Пользователи пилота один раз отключают или удаляют распакованную копию, устанавливают расширение по ссылке из Chrome Web Store и повторно подключают свои инстансы GitLab.

## Следующие версии

Выполните `npm run release -- <версия>`, подставив номер выше последней загруженной версии. В **Package** той же карточки нажмите **Upload New Package** и отправьте обновление на проверку. После публикации Chrome доставит обновление пользователям, которые установили расширение из магазина. Ссылка и ID расширения сохранятся. [Обновление карточки](https://developer.chrome.com/docs/webstore/update#upgrade-your-item)

## Текст карточки

**Название** — Markdown Review for GitLab™

**Основной язык** — English

**Категория** — Developer Tools

### English description

Review Markdown changes in the GitLab™ merge request Changes tab. The Markdown view formats headings, tables, lists and code in both inline and side-by-side diffs. Switch to the source diff when you need it.

GITLAB is a trademark of GitLab Inc. in the United States and other countries and regions.

Use the left gutter to open a native GitLab discussion on a changed line or a supported range. Draw a range across line numbers or select it with Shift-click. Your comments stay in the merge request and are visible to teammates who use GitLab.

Connect GitLab.com or a self-managed HTTPS instance through the extension popup. Each connection uses your existing GitLab session.

This extension is not affiliated, endorsed, sponsored, or approved with or by GitLab Inc.

### Описание на русском

Ревью Markdown на вкладке Changes в merge request GitLab™. Расширение форматирует заголовки, таблицы, списки и код как в одной колонке, так и в Split. В любой момент можно открыть исходный дифф.

GITLAB is a trademark of GitLab Inc. in the United States and other countries and regions.

Через левую колонку можно открыть штатное обсуждение GitLab для изменённой строки или диапазона. Выделите диапазон мышью или через Shift. Коллеги увидят комментарии прямо в merge request.

Подключите GitLab.com или корпоративный GitLab по HTTPS в меню расширения. Расширение использует текущую сессию GitLab.

This extension is not affiliated, endorsed, sponsored, or approved with or by GitLab Inc.

[Требования GitLab к товарным знакам](https://handbook.gitlab.com/handbook/marketing/brand-experience/trademark-guidelines/#1-use-of-the-trademarks)

## Privacy practices

**Single purpose** — Show rendered Markdown diffs in GitLab merge requests and open GitLab's native discussions on the matching lines or ranges.

**`activeTab`** — When the user opens the extension popup, the extension checks whether the active tab is a GitLab merge request and offers to enable Markdown review for that host.

**`scripting`** — The extension registers bundled JavaScript and CSS on merge request pages of user-enabled GitLab hosts and activates the view in already-open merge requests on those hosts.

**`storage`** — Store the configured GitLab origins and each origin's Markdown or Raw preference locally in Chrome.

**Optional host access `https://*/*`** — Self-managed GitLab can run on any HTTPS hostname. At runtime the extension asks Chrome for access to the specific hostname the user chooses. It uses that permission to add the Markdown view on its merge request pages and to read Markdown, diff data and supported media from the same GitLab origin. The extension checks the configured origin before activating the view.

**Remote code** — No. The Markdown parser and all extension code are bundled with the extension. The GitLab API returns data that is rendered locally.

**Data usage** — Disclose **Website content**. The extension handles GitLab merge request URLs, file paths, diff metadata, Markdown and media to display the requested view. It stores only enabled origins and view preferences in Chrome. It does not record a browsing history or send usage data to the publisher. Chrome attaches the existing GitLab session to same-origin requests. When the user requests an external media preview, the browser makes a cross-origin HTTPS request without cookies or a page referrer. GitLab receives any comment the user submits through its own form. The publisher should review and confirm the three Limited Use certifications. [Описание полей](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

**Test instructions** — In a signed-in GitLab test project over HTTPS, open a merge request with a changed `.md` file and select **Enable on this GitLab** in the extension popup. Open **Changes**, switch between Markdown and Raw, then open a native comment with the left gutter. On a continuous changed range on one side, drag over the source line numbers or use Shift-click. The extension opens GitLab's own editor. A GitLab account with permission to comment is needed to submit.
