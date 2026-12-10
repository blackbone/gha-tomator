# Технический план: публичная панель GitHub Actions

Дополняет [spec.md](spec.md). Только план: кода и запусков CI нет.

## 1. Архитектура

```
Browser ── same origin ──► Cloudflare Worker (один деплой)
  React SPA (static assets)     ├─ /assets, /*  → SPA (index.html fallback)
  TanStack Query (кеш в памяти) ├─ /auth/*      → вход, callback, выход
                                └─ /api/*       → Hono, типизированные маршруты → api.github.com
```

- Один домен, один Worker: Static Assets + Hono API. Без SSR, без микросервисов.
- Своего состояния нет: ни БД, ни KV, ни очередей. Сессия целиком в зашифрованной cookie.
- Публичный сайт ≠ публичный доступ: каждый запрос к GitHub идёт с user token владельца cookie.
- Все вызовы GitHub только через Worker, потому что токен не попадает в JS. Worker — набор явных маршрутов, не прокси.

### Что делает фронтенд, а что Worker

| Фронтенд (без сервера) | Worker (stateless) |
|---|---|
| Роутинг, UI, тема | OAuth callback: обмен `code` + `code_verifier` на токен (нужен client secret) |
| Разбор YAML, граф, точечный патч, diff | Шифрование и проверка сессии |
| Валидация workflow, поиск циклов | Вызовы GitHub с user token по белому списку маршрутов |
| Расписание polling, ETag в памяти | Проверка допустимых ref/путей при записи, повторная валидация |
| Построение формы dispatch | CSRF, rate limit, `Cache-Control: private, no-store` |

## 2. Стек

| Слой | Выбор | Примечание |
|---|---|---|
| Язык | TypeScript strict | `noUncheckedIndexedAccess` |
| Сборка | Vite, pnpm | один пакет |
| UI | React, React Router, TanStack Query | |
| Стили | Tailwind, shadcn/ui, Lucide | dark по умолчанию, светлая по переключателю, без анимаций |
| Граф | React Flow (`@xyflow/react`), авто-раскладка elkjs или dagre | canvas можно взять из [workflow-editor](https://github.com/timoa/workflow-editor) (MIT), YAML-экспорт оттуда не брать |
| YAML | `yaml` (eemeli) | парсинг с диапазонами узлов, патч по исходному тексту |
| Валидация | `@actions/workflow-parser` | схема workflow; ацикличность и ссылки `needs` — свой код |
| Diff | `diff` (jsdiff) + свой рендер | unified, построчно |
| YAML-вкладка | CodeMirror 6 | легче Monaco |
| API | Hono на Workers, Zod | |
| GitHub-клиент | `@octokit/core` + `@octokit/plugin-rest-endpoint-methods` + `@octokit/graphql` | работают на `fetch`. Совместимость с Workers проверить в спайке (Ф0). Запасной вариант: тонкая обёртка на `fetch`. |
| Тесты | Vitest (логика, YAML-патчи, Worker-маршруты через `@cloudflare/vitest-pool-workers`), Playwright (сценарии) | |

## 3. Структура проекта

```
/
  src/                       # SPA
    main.tsx  router.tsx
    api/                     # fetch-клиент, ключи запросов, ETag-кеш
    features/
      auth/                  # вход, экран «App не установлена»
      repos/                 # repo picker
      checks/                # Проверки по ветке/SHA
      runs/                  # список прогонов, карточка run
      dispatch/              # форма из inputs
      editor/                # полотно, панель свойств, YAML, diff, публикация
    lib/
      yaml/                  # parse.ts patch.ts graph.ts validate.ts cycles.ts
      poll.ts                # интервалы, backoff
    components/ui/           # shadcn
  worker/
    index.ts                 # Hono app, assets fallback
    auth.ts                  # /auth/login, /auth/callback, /auth/logout
    session.ts               # AES-GCM seal/unseal cookie
    gh.ts                    # фабрика Octokit на запрос, маппинг ошибок, Retry-After
    guard.ts                 # CSRF, rate limit, проверки ref/path
    routes/
      repos.ts checks.ts runs.ts dispatch.ts files.ts publish.ts
  shared/
    schemas.ts               # Zod: входы API и формы ответов
  e2e/                       # Playwright
  wrangler.jsonc
```

## 4. API (same-origin, `/api`)

Все ответы `Cache-Control: private, no-store`. Входы валидируются Zod. `:owner/:repo` проверяется по формату. Доступ проверяет GitHub.

| Метод и путь | GitHub | Примечание |
|---|---|---|
| `GET /api/me` | `GET /user` | login, avatar |
| `GET /api/installations` | `GET /user/installations` | пагинация |
| `GET /api/installations/:id/repos?page=` | `GET /user/installations/{id}/repositories` | включает `permissions` |
| `GET /api/r/:o/:r/branches?q=` | `GET /repos/{o}/{r}/branches` | |
| `GET /api/r/:o/:r/commit/:ref` | `GET /repos/{o}/{r}/commits/{ref}` | ref → SHA |
| `GET /api/r/:o/:r/checks/:sha` | `.../commits/{sha}/check-runs`, `.../status` | ETag |
| `GET /api/r/:o/:r/runs?head_sha=&workflow=&branch=` | `GET /repos/{o}/{r}/actions/runs` | ETag |
| `GET /api/r/:o/:r/runs/:id` | `.../actions/runs/{id}` + `/jobs` + `/artifacts` | один ответ, ETag по каждой части |
| `GET /api/r/:o/:r/workflows` | `.../actions/workflows` | |
| `GET /api/r/:o/:r/file?ref=&path=` | `GET /repos/{o}/{r}/contents/{path}?ref=` | сырой текст + blob SHA. Для редактора также HEAD `ci`. |
| `POST /api/r/:o/:r/dispatch` | `POST .../workflows/{id}/dispatches` | `X-GitHub-Api-Version: 2026-03-10`, отдаёт `workflow_run_id` |
| `POST /api/r/:o/:r/publish` | GraphQL `createCommitOnBranch` (+ REST `git/refs`, `pulls` для PR) | см. §8 |

ETag: клиент хранит ETag по ключу запроса в памяти и шлёт `If-None-Match`. Worker пробрасывает заголовок в GitHub и 304 обратно. 304 не тратит primary rate limit.

## 5. Вход и сессия

### 5.1 Поток

1. `GET /auth/login` → Worker генерирует `state` и `code_verifier`. Кладёт их в cookie `__Host-oauth` (AES-GCM, `HttpOnly; Secure; SameSite=Lax; Max-Age=600`). Редирект на `github.com/login/oauth/authorize?client_id&redirect_uri&state&code_challenge&code_challenge_method=S256`.
2. `GET /auth/callback?code&state` → сверка `state` с cookie, обмен `code` + `code_verifier` + `client_secret` на токен. Удаление `__Host-oauth`.
3. Worker создаёт `__Host-s` = AES-GCM(`{tok, exp, uid, login}`) с ключом `SESSION_KEY`. Атрибуты: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=exp-now-60`. Refresh token отбрасывается.
4. Редирект в SPA. SPA вызывает `/api/me`.
5. `POST /auth/logout` → отзыв токена (`DELETE /applications/{client_id}/token`, basic auth client id/secret), очистка cookie.

### 5.2 Жизненный цикл

- Сессия ≤ 8 ч (срок токена). Истекла или GitHub вернул 401 → Worker чистит cookie и отдаёт 401, SPA показывает «Войти снова».
- Ротация `SESSION_KEY` инвалидирует все сессии. Это допустимо.
- Токен и секреты не логируются. В логах Worker нет заголовков `Authorization`/`Cookie`.
- В App включены expiring user tokens. Installation token и private key App в Worker не нужны.

### 5.3 Защита

- CSRF: мутации (`POST`) требуют совпадения `Origin` с собственным origin и заголовок `X-Requested-With: githubkins`. `SameSite=Lax` + обязательный JSON (`Content-Type: application/json`) дают preflight для кросс-доменных попыток.
- Rate limit: Workers Rate Limiting binding. По `uid` для `/api/*`, по IP для `/auth/*`. Отдельный жёсткий лимит на `dispatch` и `publish`.
- Нет произвольного прокси: только маршруты из §4, URL к GitHub строятся на сервере.
- Нет общего кеша: `Cache-Control: private, no-store`, Cache API не используем.
- CSP: `default-src 'self'`, картинки с `avatars.githubusercontent.com`.

## 6. Матрица прав GitHub App

| Permission | Уровень | Используют маршруты |
|---|---|---|
| Metadata | read | installations, repos, branches |
| Contents | write | file (read), publish (write), refs для PR |
| Workflows | write | publish любых `.github/workflows/*` |
| Actions | write | runs, workflows (read), dispatch (write) |
| Checks | read | checks |
| Commit statuses | read | checks |
| Pull requests | write | publish в режиме PR |

| Действие | Минимальная роль user | Отказ GitHub при нехватке |
|---|---|---|
| Чтение | read | 404 (private) / 403 |
| Dispatch | write | 403/404 |
| Коммит в `ci` | write + правила `ci` | 403/422 |
| PR в `ci` | write | 403/422 |

UI берёт `permissions.push` из списка репо для подсказок. Решение всегда за GitHub на каждом действии.

## 7. Обновление статусов (polling)

TanStack Query, без WebSocket и серверного состояния.

| Данные | Интервал | Условие |
|---|---|---|
| Открытый run в `queued`/`in_progress` (+ jobs) | 5–10 с, джиттер | стоп после `completed` |
| Список прогонов, проверки по SHA | 20–30 с | экран видим |
| Завершённый run | нет | |

- `refetchIntervalInBackground: false`, `refetchOnWindowFocus: true`, `refetchOnReconnect: true`.
- Запрашиваются только данные открытого экрана.
- ETag на всех GET из §4.
- 429/403-secondary: Worker отдаёт `Retry-After` (из GitHub или из `x-ratelimit-reset`). Клиент ставит polling на паузу на это время. Без заголовка экспоненциальный backoff от 60 с, потолок 15 мин.
- UI показывает время последнего успешного обновления. Данные старше 3 интервалов или после ошибки помечены как устаревшие.
- Логи не стримим: ссылки на GitHub (`html_url` run/job).
- Бюджет: один активный run ≈ 2 запроса / 7 с ≈ 1000/ч, большая часть 304. Лимит user token 5000/ч.
- Webhooks + SSE только если замеры покажут, что polling не тянет.

После dispatch SPA сразу открывает `/:owner/:repo/runs/:workflow_run_id`. Пока run ещё не виден в API (404 первые секунды), карточка показывает «создаётся» и повторяет GET с backoff. POST dispatch автоматически не повторяется никогда.

## 8. Запись в CI

### 8.1 Клиент

1. Загрузка: `file?ref=ci&path=...` → текст + `baseHead` (SHA HEAD `ci`).
2. Правки графа → точечный патч исходного текста по диапазонам узлов (`yaml` с `keepSourceTokens`). Добавление `needs` — вставка строки с отступом соседних ключей job. Удаление последней зависимости — удаление строки `needs`. Остальной текст не трогается. Нет правок → исходная строка без сериализации.
3. Перед публикацией: валидация (`@actions/workflow-parser` + циклы + ссылки) и unified diff.

### 8.2 Сервер (`POST /publish`)

Вход (Zod): `{ path, content, baseHead, mode: "commit" | "pr", message }`.

1. Проверка: `path` ∈ `.github/workflows/*.y(a)ml`, размер ≤ лимита, YAML парсится, `needs` ацикличен. Целевая ветка вычисляется на сервере: `ci` или `ci-edit/<login>-<ts>`. Клиент ref не передаёт.
2. `mode=commit`: GraphQL `createCommitOnBranch` с `branch: ci`, `expectedHeadOid: baseHead`, `fileChanges.additions[{path, contents: base64}]`. Если HEAD ≠ `baseHead`, GitHub отклоняет мутацию, Worker отдаёт `409 stale` с актуальным HEAD.
3. Отказ из-за правил ветки → `409 protected`, SPA предлагает PR.
4. `mode=pr`: `POST git/refs` создаёт `ci-edit/...` от `baseHead` → `createCommitOnBranch` в неё → `POST pulls` base `ci`. Ответ: URL PR.
5. Коммиты подписываются GitHub и авторизуются пользователем.

Почему не Contents API `PUT`: он сверяет только blob SHA файла, не HEAD ветки. Ветка могла сдвинуться другими файлами (например, скрипт, от которого зависит workflow). `expectedHeadOid` даёт проверку всей ветки.

### 8.3 Спайк на тестовом репо (до реализации, Ф0)

- `createCommitOnBranch` с user token App: запись в `.github/workflows/*` при Workflows:write. Отказ без него. Отказ при устаревшем `expectedHeadOid`. Форма ошибок.
- Запрет прямого пуша ruleset'ом на `ci`: форма ошибки для перехода к PR.
- Dispatch: `200` + `workflow_run_id` с версией API 2026-03-10. Два параллельных dispatch дают разные id.
- `run.referenced_workflows[].sha`, `job.workflow_sha`, формат имён check runs, поведение re-run (spec §10 П1–П7).
- Octokit-пакеты собираются и работают в Workers.

## 9. Деплой

- `wrangler.jsonc`: `assets` с `not_found_handling: "single-page-application"`, `main: worker/index.ts`, binding rate limit.
- Секреты (`wrangler secret put`): `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_KEY` (32 байта, base64).
- Две среды: `preview` и `production`, у каждой своя GitHub App (свой callback URL).
- Настройки App: публичная, права из §6, webhooks выключены, expiring tokens включены, callback `https://<domain>/auth/callback`, «Request user authorization during installation» включено.
- CI самого проекта: `pnpm i --frozen-lockfile`, typecheck, Vitest, Playwright на preview, `wrangler deploy` по тегу.

## 10. Порядок реализации

| Фаза | Объём | Готово, когда |
|---|---|---|
| Ф0 | Спайк §8.3, каркас Vite + Worker + Hono, тема | все П-проверки записаны |
| Ф1 | Вход: login/callback/logout, сессия, CSRF, rate limit | вход/выход, 401 → повторный вход |
| Ф2 | Repo picker, экран «App не установлена» | пагинация, deep links |
| Ф3 | Checks по ветке/SHA, список runs, карточка run, polling | смена статуса видна без перезагрузки |
| Ф4 | Dispatch: форма из inputs на выбранной ветке, переход по `workflow_run_id` | два параллельных запуска открывают свои run |
| Ф5 | Редактор: граф, правка `needs` стрелками, панель свойств, YAML-вкладка, валидация, diff | приёмка spec A1–A3 на фикстурах |
| Ф6 | Publish: commit/PR, stale/protected | spec A4, A7 |

## 11. Приёмка (Playwright + тестовый org)

| # | Сценарий |
|---|---|
| T1 | Два пользователя с разными правами: каждый видит только свои private repo. Прямой GET чужого repo → 404. |
| T2 | Read-only пользователь: кнопки запуска и публикации неактивны. Прямой POST dispatch/publish → отказ GitHub, проброшенный как 403/404. |
| T3 | Смена статуса run видна без перезагрузки в пределах 10 с. |
| T4 | Два одновременных запуска открывают каждый свой run (`workflow_run_id` разные, карточки разные). |
| T5 | Устаревший diff: пользователь A открыл файл, B закоммитил в `ci`, A публикует → `409 stale`, коммит B на месте, правки A на экране. |
| T6 | No-op: открыть и сохранить без правок нельзя, текст патча = исходник побайтно (unit). |
| T7 | Соединение двух jobs: diff только в `needs` на фикстуре с комментариями, anchors, выражениями, неизвестными полями, `strategy.matrix`, `concurrency` (unit). |
| T8 | Цикл отклоняется на полотне и на сервере. |

Unit-фикстуры YAML: anchors/aliases/merge keys, flow-стиль `needs: [a, b]`, block-стиль, `needs: a`, CRLF, отсутствие финального `\n`, комментарии внутри `needs`.

## 12. Решения, меняющие архитектуру

1. **Все вызовы GitHub через Worker.** Это следствие требования «токен не в JS». Фронтенд не ходит в api.github.com напрямую.
2. **Запись через GraphQL `createCommitOnBranch`, не Contents API.** Только он даёт атомарную проверку HEAD ветки (`expectedHeadOid`). Подтвердить в спайке.
3. **Нет installation token и private key App в Worker.** Только user token.
4. **Воспроизведение старого CI ограничено скриптами.** `uses:` не принимает выражения, поэтому YAML reusable всегда с HEAD `ci`. Полное воспроизведение зависит от поведения re-run (П5).
