# Исправления и результаты проверки

> Исторический отчёт по восьми исправлениям. Новые результаты R-1/L-1 и регрессий находятся в [EXTRA_VALIDATION.md](EXTRA_VALIDATION.md).

Работа выполнена в отдельной копии исходного архива, в ветке `fix/platform-regressions`. Базовый коммит: `7ab05e6` (точное содержимое исходников). Архив `final(2).zip` использован только как документация. Область изменений — восемь замечаний; R-1, L-1, Playground и CSS не перерабатывались.

## Восемь замечаний

Все восемь замечаний подтвердились в исходном коде. Режим `all` уже был реализован в `cmd/main.go`, но штатный Deployment выбирал только `workload`. Маркеры RBAC публикаций находились у объявления типа и не попадали в результат controller-gen.

| № | Проблема | Исправление | Изменённые файлы | Выполненная проверка и фактический результат |
| --- | --- | --- | --- | --- |
| 1 | Штатно стартовал только Workload; отсутствовал RBAC публикаций | Один manager с `--controller=all`; маркеры перенесены в распознаваемый генератором блок; добавлено право `/finalizers` для `blockOwnerDeletion`; RBAC сгенерирован | `config/manager/manager.yaml`, `config/default/kustomization.yaml`, `cmd/main.go`, `internal/controller/aipublication_controller.go`, `config/rbac/role.yaml`; `test/config/deployment_test.go`, `internal/controller/manager_regression_test.go` | Kustomize: 19 объектов, один Deployment, совпадающие ServiceAccount/Binding. В envtest оба контроллера запущены с ограниченным пользователем, которому выданы только права сгенерированного ClusterRole; созданы Deployment, Service, Backend, AIServiceBackend и AIGatewayRoute, Configured=True. **Пройдено**; реальный rollout стенда заблокирован kind. |
| 2 | Старая форма брала новую resourceVersion из списка | Версия фиксируется при открытии; PATCH без версии запрещён; 409 перечитывает объект для явного повторного сохранения, при сбое перечитывания повторный PATCH блокируется | `ui/src/App.jsx`, `ui/src/App.test.jsx`, `ui/package.json`, `ui/package-lock.json`, `ui/vite.config.js` | Реальный React App с управляемым API: RV1/1Gi → сервер RV2/2Gi → обновление списка → сохранение. Отправлен RV1, получен 409, сервер сохранил 2Gi; повторное подтверждение использует RV2. **Пройдено**. |
| 3 | Configured подтверждал поколение, которое не обрабатывалось | Передаётся обработанная публикация; проверяются UID/generation/deletionTimestamp; используется APIReader, optimistic lock, RetryOnConflict и сравнение статуса; периодическая повторная обработка покрывает пропуск устаревшего результата | `internal/controller/aipublication_controller.go`, `cmd/main.go`, `internal/controller/publication_regression_test.go` | Настоящие конкурентные записи в envtest во время создания дочернего ресурса и перед status PATCH: новый generation, новый UID и удаление не получают старый результат; конфликт повторяется с сохранением другого condition; повторный reconcile не делает PATCH. **Пройдено**. |
| 4 | CreateOrUpdate мог присваивать существующий Envoy-объект | Общий `reconcileOwned` принимает `client.Object`; сверяет UID, name, kind, apiVersion контролирующего владельца; отклоняет удаляемые объекты; Update с resourceVersion повторяется при конфликте | `internal/controller/ownership.go`, `internal/controller/aipublication_controller.go`, `internal/controller/publication_regression_test.go` | Для каждого из трёх Envoy-типов проверены отсутствие владельца, чужой владелец, прежний UID, неверный kind и удаление: объект остаётся неизменным, Configured=False. Собственный Backend обновляется без смены UID, конфликт сохраняет параллельную аннотацию. Существующие Workload-тесты сохранения defaults прошли. **Пройдено**. |
| 5 | При ошибке API отображались фиктивные Ready/Configured | Рабочие списки пусты; явные loading/error; реальные старые данные помечены неактуальными; demo изолирован, при переключении очищаются списки и выбор; запоздалые ответы прошлого режима игнорируются | `ui/src/App.jsx`, `ui/src/App.test.jsx` | Первый 503: нет gemma-assistant/my-gemma/фиктивной готовности, публикация недоступна. После восстановления показаны фактические данные; переход demo→live не отправляет фиктивную публикацию. **Пройдено**. |
| 6 | install/uninstall скрывали ошибку сборки | Убраны подавление stderr и `\|\| true`; результат сборки захватывается только при успехе; ошибка kubectl остаётся ошибкой make | `Makefile`, `test/scripts/test_commands.py` | Подмена Kustomize, включая частичный ошибочный stdout, не вызывает kubectl; ошибки kubectl распространяются. Дополнительно настоящий Kustomize с повреждённым YAML: обе цели exit 2, kubectl не вызван. **Пройдено**, без обращения к кластеру. |
| 7 | E2E зависел от ambient context, совпадений подстрок и не очищался при сбое | На каждый запуск новый кластер/частный kubeconfig; точное сравнение имени; существующий кластер сохраняется, выбирается уникальное имя; EXIT/INT/TERM trap; helper сохраняет переданное окружение и cwd; guard в suite; TokenRequest передаётся через stdin без временного файла | `Makefile`, `scripts/test-e2e.sh`, `test/e2e/e2e_suite_test.go`, `test/e2e/e2e_test.go`, `test/utils/utils.go`, `test/utils/utils_test.go`, `test/scripts/test_commands.py` | Управляемые команды: чужой ambient kubeconfig не используется, похожее имя не считается совпадением, существующий кластер не изменяется/удаляется, ошибка теста 23 сохраняется, export/context failures очищают созданный кластер и файлы. Go helper сохраняет KUBECONFIG и cwd. E2E компилируется. **Пройдено для изоляции**, реальный запуск остановлен kind до создания узла. |
| 8 | kubeconfig был привязан к HOME и не исключён из Git | Корень по BASH_SOURCE; приоритет LAB_KUBECONFIG → KUBECONFIG → корневая `.build/kubeconfig`; относительный override разрешается до смены cwd; сохранён guard kind-ai-workload-lab; добавлен `/.build/` | `scripts/lab-env.sh`, `scripts/validate-crd.sh`, `scripts/wait-workload.sh`, `.gitignore`, `test/scripts/test_commands.py` | Перенесённый проект с пробелами и другая cwd, source и явный override работают; неверный контекст отклоняется обоими вызывающими скриптами; `git check-ignore .build/kubeconfig` успешен. **Пройдено**. |

Небольшие сопутствующие правки для обязательного линтера: общая константа имени порта `http` в Workload/Publication и один пробел в старом блочном комментарии теста. Логика поиска контейнера через `slices.IndexFunc` сохранена. Старый комментарий не удалён.

## Соответствие исходным заданиям

«Автотест» ниже означает реальные проверки Kubernetes API в envtest либо React-компонента с управляемым fetch. Envtest не запускает scheduler, kubelet, garbage collector, Ollama или Envoy; статус Accepted и реальный ответ модели нельзя подтвердить этими тестами.

| Задание | Проверка кода | Автоматическая проверка | Сквозная проверка |
| --- | --- | --- | --- |
| P-1 | Namespaced AIPublication, ai.platform.io/v1alpha1, modelName, /status; схема не изменена | API принимает минимальную публикацию, отклоняет имя с точкой | Отдельный dry-run в kind не выполнен |
| P-2 | Backend Endpoints, DNS одноимённого Service, общий ServicePort, ownerReference, Owns | DNS/порт/владелец и все сценарии отказа от присваивания — пройдены | Не выполнена |
| P-3 | AIServiceBackend: OpenAI и ссылка на Envoy Backend | Создание, поля ссылки и владельца — пройдены | Accepted=True от Envoy не проверен |
| P-4 | Alias namespace/name, Gateway platform-system/ai-gateway, default Qwen и modelNameOverride | Поля маршрута, alias, default/смена модели — пройдены | Трафик к модели и HTTP 404 неизвестного alias не проверены |
| P-5 | Configured текущего поколения, Owns всех дочерних ресурсов | Гонки статуса, RBAC и восстановление маршрута по событию работающего manager — пройдены | Ответ Qwen, рост input/output tokens и восстановленный трафик не проверены |
| W-1 | Модели, replicas, requests/limits, /status и существующая схема сохранены | Исходные envtest-проверки имён, моделей, количества реплик и resource units — пройдены | Отдельный kind dry-run не выполнен |
| W-2 | Deployment с Ollama; контейнер обновляется по имени; defaults сохраняются | Создание/обновление Deployment, ресурсов и API defaults — пройдены | Реальный Pod и модель не запускались |
| W-3 | ClusterIP, селектор UID, targetPort=http, ServicePort и Owns | Создание и восстановление Service, порт/defaults — пройдены | Endpoint и ответ через port-forward не проверены |
| W-4 | Ready только при rollout текущего поколения, ScaledDown для нуля | Исходные тесты rollout/масштабирования/конфликтов статуса — пройдены | Живой цикл 1→0→1 и трафик не проверены |
| UI-1 | API team-a, ручное/автообновление, loading/error, статус поколения | 503→восстановление, пустые/реальные списки, устаревшие условия, demo→live — пройдены | Сверка браузера с живым kubectl не выполнена |
| UI-2 | POST/PATCH/DELETE, readOnly имя, сохранённый resourceVersion | Создание, already exists, редактирование replicas/памяти, удаление, RV1/RV2/409 и отсутствие RV — пройдены | Через живой Kubernetes proxy не выполнена |
| UI-3 | Только Ready текущего поколения; имя/модель выбранной нагрузки; удаляется только публикация | Выбор, POST модели, DELETE только aipublications и сохранение workload — пройдены | GC маршрута с сохранением готовой модели и запрос через Gateway не проверены |

`PROJECT`, API/DeepCopy, сгенерированные CRD и внешние CRD сохранены без изменений после штатной генерации. `go.mod`/`go.sum` и версии ранее существовавших npm-пакетов не изменены. В npm добавлены только инструменты UI-тестирования и их зависимости. RBAC перегенерирован, вручную не редактировался.

## Фактические проверки

| Команда | Результат |
| --- | --- |
| `make manifests generate` | Успех; сгенерирован полный RBAC, остальные сгенерированные файлы стабильны |
| `make lint-fix` | Успех, 0 issues; custom golangci-lint с logcheck |
| `bin/golangci-lint run --build-tags=e2e` | Успех, 0 issues; отдельно проверены файлы e2e |
| `make test ENVTEST_K8S_VERSION=1.34.1` | Успех: Go/envtest, включая manager с ограниченным RBAC; покрытие internal/controller 89.7%, internal/platform 100% |
| `make build` | Успех; go fmt/go vet выполнены Makefile |
| `go test -tags=e2e ./test/e2e -run '^$'` | Успех компиляции; e2e-сценарии этой командой не запускались |
| `make test-scripts` | Успех: 9 тестов, управляемые команды без реального Kubernetes |
| `npm ci --prefix ui` | Успех, установка по итоговому lockfile |
| `npm test --prefix ui` | Успех: 9 тестов реального React App в jsdom |
| `npm run build --prefix ui` | Успех Vite production build |
| `bin/kustomize build config/default` | Успех, 19 объектов; проверены manager, аргументы, ServiceAccount и Binding |
| Настоящий Kustomize с повреждённым YAML, install/uninstall | Обе команды завершаются exit 2, kubectl не вызван |
| `git diff --check` | Успех |
| `make test-e2e CERT_MANAGER_INSTALL_SKIP=true` | **Не пройден:** rootless kind требует `Delegate=yes`; узел не создан, Go e2e не стартовал; временный kubeconfig/каталог очищены |

Проверка воспроизводимости ошибок на отдельной базовой копии: новые UI-тесты дали 5 ожидаемых падений из первоначальных 7 тестов; 21 тест публикации дал 15 ожидаемых падений и 6 успешных случаев; проверки default Deployment и сохранения окружения helper также упали. В исходных install/uninstall, переносимости lab-env и gitignore получены четыре ожидаемых провала утверждений. Исправленные версии проходят; существующие тесты не ослаблялись.

## Версии среды и ограничения

Фактически использованы: Linux amd64; Go 1.26.0; Node 24.22.3; npm 11.19.1; Python 3.12.14; Docker 29.9.2 (rootless); kind 0.30.0; kubectl 1.34.2; Kustomize 5.8.1; controller-gen 0.22.0; golangci-lint 2.13.1 с logcheck; envtest kube-apiserver 1.34.1 и etcd 3.6.4; Vitest 2.1.9, jsdom 25.0.1, Testing Library React 16.1.0. Среда: 3 CPU, около 9.7 GiB RAM.

Для kind выбран требуемый `kindest/node:v1.34.2`; образ скачан, но кластер не стартовал. В среде отсутствует пользовательская systemd-сессия и делегирование cgroup, необходимые этому rootless Docker. Проверка не переводилась на пользовательский текущий kubectl context. Docker daemon и настройки среды не изменялись.

В индексе setup-envtest отсутствует asset 1.34.2, поэтому API-тесты выполнены на доступной 1.34.1. Это явно отличается от требуемого полного стенда 1.34.2. Первоначальный сетевой сбой загрузки зависимости линтера устранён загрузкой того же тега из исходного публичного репозитория; версии проекта не менялись.

Невыполненные шаги: запуск kind 1.34.2; deployment manager в настоящем кластере; rollout Qwen; установка и интеграция Gateway/Prometheus; живой HTTP-ответ; рост метрик обоих типов токенов; восстановленный трафик после удаления маршрута; garbage collection публикации с сохранением Ready workload; браузерная проверка через живой proxy.

## Запуск

Быстрые проверки и запуск UI описаны в корневом `README.md`. Полные команды создания отдельного lab 1.34.2, установки зависимостей, запуска обоих контроллеров, запросов к Qwen, метрик и cleanup находятся в `docs/FULL_STACK_CHECK.md`. Для повторения сквозного прогона нужен хост с рабочим Docker/kind и доступом к registry/загрузке модели. Сгенерированные внешние схемы не заменяют установку Envoy-контроллеров.
