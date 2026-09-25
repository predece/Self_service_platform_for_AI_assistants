# Этап 1. Ollama в кластере (неделя 1)

## Требования

- Docker (интеграция с WSL 2 включена)
- kind
- kubectl

## Команды

### 1. Кластер

```bash
kind create cluster --config deploy/kind/kind-config.yaml
kubectl cluster-info --context kind-ai-platform
kubectl get node
```

### 2. Pod Вручную - и убить

```bash
kubectl apply -f deploy/ollama/00-pod-manual.yaml
kubectl get pod ollama-manual         # дождаться статуса Running
kubectl delete pod ollama-manual
kubectl get pod ollama-manual         # NotFound - pod не вернулся
```

### 3. Deployment + Service + PVC

```bash
kubectl create namespace ai-platform
kubectl apply -f deploy/ollama/10-deployment.yaml
kubectl -n ai-platform rollout status deploy/ollama
kubectl -n ai-platform exec deploy/ollama -- ollama pull qwen2.5:0.5b       # Загружается один раз - останется в PVC
```

###4. Самовосстановление

```bash
kubectl -n ai-platform delete pod -l app=ollama
kubectl -n ai-platform get pods -w         # После удаления новый pod поднимается сам
```

### 5. Проверка 

- Терминал 1:

```bash
kubectl -n ai-platform port-forward svc/ollama 11434:11434
```

- Терминал 2:

```bash
curl http://localhost:11434/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "qwen2.5:0.5b",
    "messages": [{"role":"user","content":"Привет! Ответь одним словом."}]
  }'
```

# Выводы
- Pod без контролера убит = не вернулся. Причина: его состояние никто не отслеживал.
- Pod под Deployment убит = вернулся. Причина: ReplicaSet Controller автоматически получил уведомление от Kubernetes API об удалении Pod.

