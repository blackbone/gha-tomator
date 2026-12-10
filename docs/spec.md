# ТЗ: веб-панель GitHub Actions

Статус: черновик для агента-реализатора. Технический план: [tech-plan.md](tech-plan.md).
Ограничения GitHub сверены с документацией 2026-12-10 (см. §11).

## 1. Цель и границы

Stateless веб-панель с тремя разделами:

1. **Проверки** — статусы по ветке и SHA.
2. **Сборки** — ручной запуск workflow с параметрами и карточка прогона.
3. **Редактор CI** — граф jobs workflow из ветки `ci` с правкой `needs` на полотне и публикацией коммитом или PR.

GitHub хранит конфиги, исполняет jobs, хранит прогоны, логи и артефакты. У панели нет БД, очередей, раннеров и хранилища. Все действия идут через user access token GitHub App текущего пользователя. Общего привилегированного токена (PAT, installation token) нет.

Вне MVP: стрим логов, webhooks/SSE, GHES, PR из форков, правка продуктовых веток, хранение раскладки графа.

## 2. Рефы: что берём и что нет

| Реф | Берём | Не берём |
|---|---|---|
| [workflow-editor.com](https://workflow-editor.com/), [repo](https://github.com/timoa/workflow-editor) (MIT, React Flow) | Большое полотно с зумом/паном, jobs как узлы, `needs` как стрелки, панель свойств выбранной job. Canvas-компоненты можно взять за основу. | YAML-сериализатор (`serializeWorkflow.ts`): у jobs с `uses` выбрасывает всё кроме `name/needs/permissions/if/uses/with/secrets`, теряет `strategy`, `concurrency`. В оригинале `needs` правится в панели, у нас — стрелками на полотне. |
| [Repo Fleet](https://repofleet.ai/features) | Выбор repo/ветки, защита от устаревшей версии файла, коммит или PR. Добавляем обязательный diff. | Карточки вместо графа, собственное хранение привязок. |
| [GitHub Run workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) | Выбор ветки, форма из `workflow_dispatch.inputs`, переход в точный run по `workflow_run_id` из [ответа dispatch API](https://docs.github.com/en/rest/actions/workflows?apiVersion=2026-03-10#create-a-workflow-dispatch-event). Из run: jobs, ссылки на логи, артефакты. | Поиск прогона по «последний запущенный». |

## 3. Модель веток

| Ветка | Содержимое | Триггеры |
|---|---|---|
| `ci` (orphan, без кода продукта) | Reusable workflows (`on: workflow_call`) в `.github/workflows/`, служебные скрипты в `scripts/` | Нет `push`/`pull_request` для продукта. Пуш в `ci` сборку не запускает. Опционально `ci-lint.yml` на `push: branches: [ci]`, только линт YAML/скриптов. |
| `master` (default) | Тонкие точки входа: `checks.yml` (авто), `build.yml` (ручная) | `push`, `pull_request`, `workflow_dispatch` |
| `release` | Те же тонкие точки входа | то же |

Правила:

- Reusable workflows обязаны лежать в `.github/workflows/`. Вызов из другой ветки только полным путём `{owner}/{repo}/.github/workflows/{file}@ci`. Форма `./...` берёт файл из того же коммита, поэтому не подходит.
- `workflow_dispatch` срабатывает, только если workflow есть в default branch. Поэтому `build.yml` обязан быть в `master`, даже если запускается на `release`. При запуске на `release` используется версия файла из `release`.
- `uses:` не принимает выражения. Ref `@ci` фиксирован в точке входа. Подмену версии CI на лету через input сделать нельзя (см. §3.2).
- Entry-файлы содержат захардкоженный `owner/repo`. При переименовании репо их надо править.

### 3.1 Три идентификатора результата

Карточка прогона показывает раздельно:

| Что | Откуда |
|---|---|
| Исходный ref и SHA продукта | `run.head_branch`, `run.head_sha` |
| SHA CI (версия reusable workflow) | `run.referenced_workflows[].sha` (API), внутри job `job.workflow_sha` |
| Версия артефакта | Соглашение: build пишет версию в имя артефакта `<product>-<version>+<shortsha>` и в job summary. Формат версии — открытый вопрос (§12). |

### 3.2 Воспроизведение пары (SHA продукта, SHA CI)

- Код продукта: `actions/checkout` без `ref` берёт `github.sha` вызывающего, то есть SHA продукта.
- Скрипты CI: второй checkout в `.ci/` с `ref: ${{ inputs.ci_scripts_sha || job.workflow_sha }}`. По умолчанию это ровно тот SHA `ci`, из которого взят reusable workflow.
- Повтор с теми же SHA: ручной `build.yml` на ветке/SHA продукта с input `ci_scripts_sha=<старый SHA CI>`. Ограничение: YAML reusable workflow всё равно возьмётся с текущей HEAD `ci`, старыми будут только скрипты. Поэтому логику держим в скриптах, YAML оставляем тонким.
- Re-run из GitHub: пинит ли он SHA reusable workflow или берёт новый HEAD `ci`, в доках не сказано. **Проверить на тестовом репо** (§10, П5). Пока не проверено, в UI не обещаем.

## 4. Структура файлов

```
# ветка ci (orphan)
.github/workflows/
  checks.yml          # workflow_call: lint, test
  build.yml           # workflow_call: build, package, upload-artifact
  ci-lint.yml         # опционально: push в ci → только линт
scripts/
  build.sh
  test.sh
  version.sh

# ветки master и release
.github/workflows/
  checks.yml          # push + pull_request → checks.yml@ci + gate
  build.yml           # workflow_dispatch → build.yml@ci
```

### 4.1 Минимальные YAML

`ci:.github/workflows/build.yml`

```yaml
name: build (reusable)
on:
  workflow_call:
    inputs:
      target:          { type: string,  required: true }
      debug:           { type: boolean, default: false }
      ci_scripts_sha:  { type: string,  default: "" }
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4                 # продукт @ github.sha
      - uses: actions/checkout@v4                 # скрипты CI
        with:
          ref: ${{ inputs.ci_scripts_sha || job.workflow_sha }}
          path: .ci
          sparse-checkout: scripts
      - id: v
        run: echo "version=$(.ci/scripts/version.sh)" >> "$GITHUB_OUTPUT"
      - run: .ci/scripts/build.sh "${{ inputs.target }}"
        env: { DEBUG: "${{ inputs.debug }}" }
      - run: |
          echo "product: ${{ github.sha }}" >> "$GITHUB_STEP_SUMMARY"
          echo "ci: ${{ job.workflow_sha }}" >> "$GITHUB_STEP_SUMMARY"
          echo "version: ${{ steps.v.outputs.version }}" >> "$GITHUB_STEP_SUMMARY"
      - uses: actions/upload-artifact@v4
        with:
          name: app-${{ steps.v.outputs.version }}+${{ github.sha }}
          path: dist/
```

`ci:.github/workflows/checks.yml`

```yaml
name: checks (reusable)
on: workflow_call
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with: { ref: "${{ job.workflow_sha }}", path: .ci, sparse-checkout: scripts }
      - run: .ci/scripts/test.sh lint
  test:
    needs: lint
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with: { ref: "${{ job.workflow_sha }}", path: .ci, sparse-checkout: scripts }
      - run: .ci/scripts/test.sh unit
```

`master|release:.github/workflows/checks.yml`

```yaml
name: checks
on:
  push:         { branches: [master, release] }
  pull_request: { branches: [master, release] }
concurrency:
  group: checks-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
jobs:
  ci:
    uses: OWNER/REPO/.github/workflows/checks.yml@ci
    secrets: inherit
  gate:                       # имя = старое имя обязательной проверки
    name: test
    if: always()
    needs: ci
    runs-on: ubuntu-latest
    steps:
      - run: test "${{ needs.ci.result }}" = success
```

`master|release:.github/workflows/build.yml`

```yaml
name: build
on:
  workflow_dispatch:
    inputs:
      target: { type: choice, options: [linux, windows, macos], required: true }
      debug:  { type: boolean, default: false }
      ci_scripts_sha: { type: string, default: "", description: "SHA ci для скриптов, пусто = текущий" }
run-name: build ${{ inputs.target }} @ ${{ github.ref_name }}
jobs:
  build:
    uses: OWNER/REPO/.github/workflows/build.yml@ci
    with:
      target: ${{ inputs.target }}
      debug: ${{ inputs.debug }}
      ci_scripts_sha: ${{ inputs.ci_scripts_sha }}
    secrets: inherit
```

Названия check runs у jobs из reusable workflow имеют вид `<caller job> / <called job>`, например `ci / test`. Это меняет имена обязательных проверок, отсюда `gate` (§9). Формат **проверить на тестовом репо** (П6).

## 5. Авторизация и права

### 5.1 Схема

- Одна публичная GitHub App. Пользователь ставит её на аккаунт или организацию и выбирает репозитории.
- Вход через [user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app): `state` + PKCE (`S256`).
- Эффективные права = права пользователя ∩ права App ∩ репозитории установки (по докам).
- Токен живёт 8 ч. Refresh token не храним: по истечении повторный вход.
- Токен только на сервере (Worker), в зашифрованной `HttpOnly` cookie. В JS, localStorage и логи не попадает.
- Installation token не используется вообще, в том числе как fallback при отказе в записи.

### 5.2 Права GitHub App (repository permissions)

| Permission | Уровень | Зачем |
|---|---|---|
| Metadata | read | обязательно, список репо, ветки |
| Contents | write | чтение YAML из любого ref; коммит и создание ветки в `ci` |
| Workflows | write | любая запись в `.github/workflows/*` |
| Actions | write | read: runs, jobs, artifacts; write: dispatch |
| Checks | read | check runs/suites по SHA |
| Commit statuses | read | legacy-статусы по SHA |
| Pull requests | write | PR в `ci` |

Webhooks у App выключены.

### 5.3 Матрица действий

| Действие | Роль пользователя в репо | Права App | Где проверяется |
|---|---|---|---|
| Видеть репо, проверки, прогоны, артефакты | read | Metadata, Actions:r, Checks:r, Statuses:r | GitHub |
| Ручной запуск (dispatch) | write | Actions:w | GitHub |
| Коммит в `ci` | write + разрешено правилами ветки `ci` | Contents:w, Workflows:w | GitHub + сервер (ref/путь) |
| PR в `ci` | write (ветка в том же репо) | Contents:w, Workflows:w, PR:w | GitHub + сервер |

UI скрывает или дизейблит кнопки по `permissions` репозитория из API, с подсказкой «нужны права write». Это только подсказка: реальное решение всегда за GitHub, ошибка 403/404/422 показывается как есть.

## 6. Разделы и сценарии UI

Общее: тёмная тема по умолчанию, переключатель светлой. Плотные таблицы, моноширинные SHA, цвет только у статусов. Прогоны, проверки и запуск работают на телефоне. Редактор оптимизирован под десктоп.

### 6.0 Вход и выбор репо

1. Не вошёл → кнопка «Войти через GitHub».
2. Вошёл, установок нет → экран «App не установлена» со ссылкой на установку и кнопкой «Проверить снова».
3. Есть установки → список репо (с пагинацией), поиск, ссылки вида `/:owner/:repo/...`.

### 6.1 Проверки

- Ввод: ветка (селектор) или SHA (поле). По ветке разрешается в HEAD SHA, SHA показан явно.
- Таблица: check runs и commit statuses для SHA, группировка по suite/workflow. Колонки: статус, имя, длительность, ссылка в GitHub.
- Список workflow runs с `head_sha` = SHA.
- Автообновление (см. техплан §6), время последнего обновления, пометка устаревших данных.

### 6.2 Сборки

1. Список workflows с `workflow_dispatch` (из default branch).
2. Выбор workflow → выбор ветки (по умолчанию default) → форма строится из `on.workflow_dispatch.inputs` файла **на выбранной ветке**. Поддержка типов `string`, `boolean`, `choice`, `number`, `environment`. Required, default, description.
3. «Запустить» → POST dispatch → ответ содержит `workflow_run_id` → переход в `/:owner/:repo/runs/:id`.
4. Карточка run: статус, ветка/SHA продукта, SHA CI, версия артефакта (§3.1), jobs со статусами и шагами, артефакты (имя, размер, срок, ссылка), ссылка на логи в GitHub. Пока run активен, обновление каждые 5–10 с.
5. Неопределённый исход POST (таймаут, обрыв сети): автоповтора нет. Сообщение «Неизвестно, создан ли прогон» и ссылка на список прогонов workflow. Повтор только явной кнопкой.
6. Без write: кнопка «Запустить» неактивна с пояснением.

### 6.3 Редактор CI

1. Выбор репо → файл из `ci:.github/workflows/*.yml`. Загрузка содержимого и HEAD SHA ветки `ci` (`baseHead`).
2. Полотно: jobs как узлы (авто-раскладка), `needs` как стрелки, зум/пан/миникарта. Узел показывает id, name, `runs-on` или `uses`, бейджи `matrix`, `concurrency`, `if`.
3. Протянул стрелку A→B → в B добавился `needs: A`. Удалил стрелку → убрался. Цикл отклоняется сразу при соединении, с подсветкой цикла.
4. Панель свойств выбранной job: редактируемые поля MVP (§7.2), остальное только для чтения.
5. Вкладка «YAML»: исходный текст, правка руками (escape hatch). Граф перестраивается по тексту.
6. «Опубликовать» → экран: unified diff всего файла, результат валидации, режим (коммит в `ci` / PR), сообщение коммита. Запись только по кнопке «Записать».
7. Без изменений (diff пуст) кнопка записи неактивна.

## 7. Публикация

### 7.1 Правила

- Пишем только в ветку `ci` или во временную ветку `ci-edit/<login>-<timestamp>` для PR с базой `ci`. В `master`, `release` и прочие ветки редактор не пишет никогда. Сервер проверяет это независимо от клиента.
- Пути: только `.github/workflows/*.yml|*.yaml` в `ci`.
- Атомарная проверка HEAD: коммит создаётся с ожидаемым `baseHead`. Если `ci` сдвинулась, запись отклоняется целиком.
- Перед записью: валидация (парсинг YAML, схема workflow, ацикличность `needs`, ссылки `needs` на существующие jobs). Ошибки блокируют запись.
- Патчим исходный текст точечно, по диапазонам узлов YAML. Из графа файл не пересобирается.

### 7.2 Что MVP редактирует

| Поле | Редактирует | Как |
|---|---|---|
| `jobs.<id>.needs` | да, стрелками | замена значения или вставка/удаление строки `needs:` |
| `jobs.<id>.name` | да | только скалярное значение |
| `jobs.<id>.if` | да | только скаляр |
| `jobs.<id>.runs-on` | да | только если значение скаляр |
| `jobs.<id>.timeout-minutes` | да | скаляр |
| Весь файл | да, вкладка YAML | ручной текст пользователя |
| Всё остальное (`steps`, `strategy`, `matrix`, `concurrency`, `with`, `secrets`, `env`, `permissions`, `on`, комментарии, anchors/aliases, неизвестные поля) | нет | байты не трогаются |

Если поле задано через alias/anchor/merge key или в flow-стиле, который нельзя точечно заменить, правка через граф запрещается с подсказкой «править во вкладке YAML». Падения на переформатирование файла нет, потому что переформатирования нет.

Добавление и удаление jobs на полотне — вне MVP (§12).

### 7.3 Ошибки записи

| Ситуация | Поведение |
|---|---|
| `ci` сдвинулась (HEAD ≠ `baseHead`) | Запись отклонена. Правки остаются на экране. Кнопки «Показать новые коммиты», «Перенести правки на новую версию» (повторный точечный патч на свежий файл, новый diff). Без молчаливого мержа. |
| Прямой пуш запрещён правилами ветки | Предложить PR: создать `ci-edit/...` от `baseHead`, коммит туда, PR в `ci`. Ссылка на PR. |
| Нет прав write / нет Workflows у App | Ошибка с причиной из GitHub, правки на экране. |
| Валидация не прошла | Запись заблокирована, список ошибок со ссылкой на узел/строку. |
| Сессия истекла | Повторный вход. Несохранённые правки держим в `sessionStorage` вкладки (только текст YAML, без токенов). |
| Сеть/5xx | Повтор вручную. Для коммита повтор безопасен: при уже прошедшей записи повтор отклонится по `baseHead`. |

## 8. Ошибки и состояния общего вида

- 401 → повторный вход. 403/404 на private repo → «нет доступа или App не установлена на репо».
- 429/secondary rate limit → показать время до повтора, пауза polling по `Retry-After`/`x-ratelimit-reset`.
- Устаревшие данные: метка «обновлено N с назад», при ошибке обновления — жёлтая пометка.
- Офлайн: polling на паузе, при восстановлении сети обновление сразу.

## 9. Миграция без двойных прогонов

0. Инвентаризация: текущие workflows в `master`/`release`, их триггеры и точные имена обязательных проверок (branch protection и rulesets).
1. Создать orphan `ci` с reusable workflows и `scripts/`. Только `workflow_call` (плюс опционально `ci-lint.yml`). Повесить ruleset на `ci` (по решению: прямой пуш для write или только PR).
2. Тест на ветке `ci-migration-test` от `master`: entry-файлы с `on: push: branches: [ci-migration-test]`. Старые workflows с фильтром `[master, release]` там не стартуют. Сверить результат, имена check runs, артефакты.
3. Переключение `master` одним коммитом: заменить старые файлы entry-файлами с теми же именами файлов и `name:`. Добавить `gate`-job с именем каждой старой обязательной проверки. Один коммит, значит каждый push видит только один набор workflows.
4. То же для `release` (cherry-pick того же коммита).
5. Открытые PR: `pull_request` берёт workflows из merge-коммита, после переключения они подхватят новые entry. Старым PR может понадобиться rebase.
6. Позже: при желании перевести обязательные проверки на новые имена (`ci / test`) и убрать `gate`. Сначала добавить новые в ruleset, дождаться зелёного, потом удалить старые.
7. Откат: revert коммита переключения.

## 10. Приёмка

| # | Проверка |
|---|---|
| A1 | Открыть файл и сохранить без правок: запись невозможна (diff пуст). Если форсировать запись (тест), файл в `ci` побайтно тот же. |
| A2 | Соединить две jobs: в diff меняется только строка/значение `needs` целевой job. Комментарии, anchors, выражения, неизвестные поля, `strategy.matrix`, `concurrency` байт-в-байт. |
| A3 | Цикл (A→B→A, и длиннее) отклоняется на полотне и при ручной правке YAML блокирует запись. |
| A4 | Пользователь без write не может опубликовать: UI блокирует, прямой вызов API получает отказ GitHub. |
| A5 | Push в `master` и `release` запускает checks на этом же SHA (`run.head_sha` = SHA пуша). Пуш в `ci` сборку не запускает. |
| A6 | Ручная сборка получает параметры. Два параллельных запуска открывают каждый свой run (разные `workflow_run_id`). |
| A7 | Устаревший `baseHead` не затирает чужой коммит в `ci`. |
| A8 | Карточка run показывает раздельно SHA продукта, SHA CI, версию артефакта. |
| A9 | Обязательные проверки на `master` не ломаются после переключения (§9). |

Тестовые проверки до реализации (на тестовом репо):

- П1. `createCommitOnBranch` с user token App пишет в `.github/workflows/*` (нужен Workflows:write) и отклоняет устаревший `expectedHeadOid`.
- П2. Ошибка при защищённой ветке и её форма, для перехода к PR.
- П3. Dispatch c `X-GitHub-Api-Version: 2026-03-10` отдаёт `200` и `workflow_run_id`.
- П4. `run.referenced_workflows[].sha` = SHA `ci` для reusable.
- П5. Re-run пинит SHA reusable workflow или берёт новый HEAD `ci`.
- П6. Формат имён check runs для jobs из reusable.
- П7. `job.workflow_sha` доступен в `with:` шага checkout.

## 11. Сверка ограничений GitHub (доки, 2026-12-10)

| Утверждение | Статус | Источник |
|---|---|---|
| Dispatch возвращает `200` с `workflow_run_id`, `run_url`, `html_url` | подтверждено доками (API 2026-03-10) | [REST workflows](https://docs.github.com/en/rest/actions/workflows?apiVersion=2026-03-10#create-a-workflow-dispatch-event) |
| До 25 inputs у `workflow_dispatch` | подтверждено | там же, [Manually run](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) |
| Dispatch: user token App требует Actions:write | подтверждено | REST workflows |
| Ручной workflow должен быть в default branch | подтверждено | Manually run |
| Вызов из другого ref только `{owner}/{repo}/path@ref`; `./` = тот же коммит | подтверждено | [Reuse workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) |
| До 10 уровней вложенности, до 50 уникальных reusable на файл | подтверждено | [Reusable reference](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations) |
| У job с `uses` допустимы `strategy`, `concurrency`, `needs`, `if`, `permissions`, `secrets`, `with`, `name` | подтверждено | Reusable reference |
| `github` context в reusable принадлежит вызывающему | подтверждено | Reusable reference |
| `job.workflow_sha` / `job.workflow_ref` дают версию reusable | подтверждено (с 2026-09, не в GHES) | [Changelog 2026-09-03](https://github.blog/changelog/2026-09-03-github-actions-early-september-2026-updates) |
| Токен App: пересечение прав user и App; 8 ч; PKCE только `S256` | подтверждено | [User access token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) |
| 304 по ETag не тратит primary rate limit при авторизованном запросе | подтверждено | [REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) |
| Запись в `.github/workflows` требует Workflows permission | общеизвестно, проверить П1 | — |
| Имена check runs `caller / called` | по опыту, проверить П6 | — |
| Re-run пинит SHA reusable | не описано, проверить П5 | — |
| `referenced_workflows` в объекте run | по схеме API, проверить П4 | — |

## 12. Открытые решения (не согласованы)

1. Формат версии артефакта и откуда она берётся (`version.sh`, тег, файл).
2. Режим ветки `ci`: прямой пуш для всех с write или только через PR.
3. Хранение раскладки графа (sidecar-файл в `ci` или только авто-раскладка). MVP: авто-раскладка.
4. Добавление и удаление jobs на полотне.
5. Нужен ли `pull_request` в entry `checks.yml` или только `push`.
6. Нужно ли полное воспроизведение YAML старого CI (а не только скриптов). Зависит от П5.
7. Граф между файлами (entry → reusable). MVP: граф одного файла.
