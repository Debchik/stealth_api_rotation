# Коммиты и ветки Artёmio

[English](git-conventions.md) · **Русский**

Ветку называем по цели задачи, каждый коммит — по тому, что в нём изменилось.
Например, в ветке `feature/chat-export` могут быть коммиты `feat:`, `test:` и `docs:`.

| Что меняем | Пример ветки | Пример коммита |
| --- | --- | --- |
| Новая возможность | `feature/chat-export` | `feat(chat): export conversations as Markdown` |
| Исправление ошибки | `bugfix/duplicate-messages` | `fix(chat): prevent duplicate messages on retry` |
| Срочное исправление в выпущенной версии | `hotfix/windows-startup-crash` | `fix(windows): prevent crash on startup` |
| Документация | `docs/offline-setup` | `docs: explain how to run Artёmio offline` |
| Рефакторинг без изменения поведения | `refactor/audio-decoder` | `refactor(audio): extract the stream decoder` |
| Производительность | `perf/history-search` | `perf(history): index messages for faster search` |
| Тесты | `test/chat-import` | `test(chat): cover empty import files` |
| Форматирование кода | `style/prompt-formatting` | `style: normalize indentation in prompt files` |
| Сборка, упаковка и зависимости | `build/electron-update` | `build: update Electron` |
| Автоматизация в GitHub Actions | `ci/release-cache` | `ci: cache dependencies for release builds` |
| Прочее обслуживание проекта | `chore/ignore-logs` | `chore: ignore local debug logs` |
| Отмена предыдущего изменения | `revert/chat-export` | `revert: remove Markdown export from chat` |

## Название ветки

Формат — `<тип>/<краткое-описание>`. После `/` пишем по-английски строчными буквами, слова разделяем дефисами. Если есть номер задачи, ставим его первым, например `bugfix/142-duplicate-messages`.

Для обычного исправления выбираем `bugfix/`. Если ошибка в выпущенной версии требует отдельного срочного релиза, выбираем `hotfix/`. В обоих случаях саму ошибку исправляем коммитом `fix:`.

## Заголовок коммита

Формат — `<тип>: <описание>` или `<тип>(<область>): <описание>`.

- Тип пишем строчными буквами. Для документации используем `docs:`. Формы `doc:`, `bugfix:` и `hotfix:` в коммитах не используем.
- Область добавляем, если она уточняет, где произошло изменение, например `chat`, `audio` или `windows`.
- После двоеточия ставим один пробел. Описание начинаем с английского глагола в повелительном наклонении, без точки в конце.
- Называем конкретный результат. Вместо `fix: fix bug` пишем `fix(audio): restore microphone after sleep`.

Если изменение нарушает обратную совместимость, ставим `!` перед двоеточием. После пустой строки объясняем, как перейти на новый формат.

```text
feat(chat)!: rename the export field from text to content

BREAKING CHANGE: Read message.content instead of message.text in exported chats.
```

## Несколько коммитов в одной ветке

**Одна ветка — одна задача.** Внутри ветки можно сделать сколько угодно коммитов. Для каждого выбираем тип по смыслу изменения. Если при разработке функции нашли и исправили ошибку в ней, добавляем коммит `fix:` в ту же ветку. Независимую задачу выносим в отдельную ветку.

### Новая функция в `feature/chat-export`

```text
feat(chat): add conversation export
feat(chat): support Markdown export
fix(chat): handle empty conversations
refactor(chat): extract the export service
test(chat): cover conversation export
docs: explain how to export a conversation
```

### Исправление ошибки в `bugfix/audio-delay`

```text
test(audio): reproduce microphone delay
fix(audio): reduce input buffer latency
refactor(audio): simplify buffer management
```

## Squash and Merge

Если все коммиты в pull request (PR) решают одну задачу, рекомендуем объединять их в один коммит в `main`.

1. В заголовке PR опишите итог всей задачи в формате заголовка коммита.
2. В [меню слияния на GitHub](https://docs.github.com/ru/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/merging-a-pull-request) выберите **Squash and merge**, если этот способ доступен в репозитории.
3. Проверьте заголовок и текст итогового коммита перед подтверждением. Если нарушена обратная совместимость, сохраните `!` в заголовке и инструкцию по переходу в `BREAKING CHANGE:`.

После слияния двух PR из примеров выше в `main` появятся два коммита. Хотя работа над экспортом завершилась правкой документации, итоговый тип — `feat`, потому что пользователи получили новую функцию.

```text
feat(chat): add conversation export with Markdown support
fix(audio): reduce microphone delay
```
