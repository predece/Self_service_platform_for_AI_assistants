# Архитектура платформы AI Self-Service

## Диаграмма взаимодействия компонентов

```mermaid
sequenceDiagram
    autonumber
    actor User as UI / Пользователь
    participant API as Control Plane API
    participant K8s as K8s API (CRD Store)
    participant Op as K8s Operator
    participant Pod as AI Model Pod (Ollama/vLLM)

    User->>API: 1. POST /api/v1/services (modelName, replicas, resources)
    API->>API: 2. Валидация запроса (OpenAPI)
    API->>K8s: 3. Создание манифеста AIService (Custom Resource)
    K8s-->>API: 4. Подтверждение создания (201 Created)
    API-->>User: 5. Ответ: Сервис зарегистрирован (Status: Pending)

    loop Event Loop
        Op->>K8s: 6. Отслеживание (Watch) ресурсов AIService
    end

    K8s->>Op: 7. Событие: Создан новый AIService
    Op->>K8s: 8. Создание Deployment и Service в кластере
    K8s->>Pod: 9. Скачивание и запуск AI-модели
    Pod-->>Op: 10. Поды готовы (Status: Ready)
    Op->>K8s: 11. Обновление status -> Running & endpoint URL
    
    User->>API: 12. GET /api/v1/services/{name}
    API->>K8s: 13. Запрос состояния CRD
    K8s-->>API: 14. Возврат данных (status: Running, endpoint: http://...)
    API-->>User: 15. Готовый URL для работы с нейросетью
