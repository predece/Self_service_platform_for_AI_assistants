// ==========================================
// Конфигурация API
// ==========================================
// Адрес бэкенда (Control Plane API)
const API_BASE_URL = 'http://localhost:3002/api/v1';

// ==========================================
// Инициализация при загрузке страницы
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    // 1. Загружаем список сервисов из бэкенда при старте
    fetchServices();

    // 2. Навешиваем обработчик на форму создания сервиса
    const createForm = document.getElementById('create-service-form');
    if (createForm) {
        createForm.addEventListener('submit', handleCreateService);
    }
});

// ==========================================
// 1. Получение списка сервисов (GET /services)
// ==========================================
async function fetchServices() {
    const tableBody = document.getElementById('services-table-body');
    if (!tableBody) return;

    try {
        const response = await fetch(`${API_BASE_URL}/services`, {
            method: 'GET',
            headers: {
                'Accept': 'application/json'
            }
        });

        if (!response.ok) {
            throw new Error(`Ошибка сервера: ${response.status} ${response.statusText}`);
        }

        const services = await response.json();
        renderServicesTable(services);

    } catch (error) {
        console.error('Ошибка при загрузке сервисов:', error);
        showNotification(`Не удалось загрузить список сервисов: ${error.message}`, 'error');
        
        // Отображение сообщения об ошибке в таблице
        tableBody.innerHTML = `
            <tr>
                <td colspan="5" class="text-center text-red-500 py-4">
                    ⚠️ Ошибка соединения с бэкендом (${API_BASE_URL}). Убедитесь, что Control Plane запущен.
                </td>
            </tr>
        `;
    }
}

// ==========================================
// 2. Отрисовка сервисов в таблице HTML
// ==========================================
function renderServicesTable(services) {
    const tableBody = document.getElementById('services-table-body');
    if (!tableBody) return;

    if (!services || services.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="5" class="text-center text-gray-500 py-4">
                    Запущенных ИИ-сервисов пока нет.
                </td>
            </tr>
        `;
        return;
    }

    tableBody.innerHTML = services.map(service => `
        <tr class="border-b hover:bg-gray-50">
            <td class="py-3 px-4 font-semibold">${escapeHtml(service.name || '—')}</td>
            <td class="py-3 px-4">${escapeHtml(service.model || '—')}</td>
            <td class="py-3 px-4">
                <span class="inline-block w-2.5 h-2.5 rounded-full ${getStatusColor(service.status)} mr-2"></span>
                ${escapeHtml(service.status || 'Pending')}
            </td>
            <td class="py-3 px-4">${service.replicas ?? 1}</td>
            <td class="py-3 px-4">
                <button 
                    onclick="deleteService('${escapeHtml(service.name)}')"
                    class="text-red-600 hover:text-red-800 font-medium text-sm">
                    Удалить
                </button>
            </td>
        </tr>
    `).join('');
}

// ==========================================
// 3. Создание нового сервиса (POST /services)
// ==========================================
async function handleCreateService(event) {
    event.preventDefault();

    const form = event.target;
    const submitBtn = form.querySelector('button[type="submit"]');

    // Собираем данные из полей формы
    const payload = {
        name: document.getElementById('service-name')?.value.trim(),
        model: document.getElementById('service-model')?.value,
        replicas: parseInt(document.getElementById('service-replicas')?.value || '1', 10),
        resources: {
            cpu: document.getElementById('service-cpu')?.value || '1000m',
            memory: document.getElementById('service-memory')?.value || '2Gi'
        }
    };

    try {
        // Блокируем кнопку на время запроса
        if (submitBtn) submitBtn.disabled = true;

        const response = await fetch(`${API_BASE_URL}/services`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.detail || errorData.message || `Ошибка ${response.status}`);
        }

        showNotification('ИИ-сервис успешно запущен!', 'success');
        
        // Сбрасываем форму, закрываем модалку и обновляем список
        form.reset();
        closeModal();
        fetchServices();

    } catch (error) {
        console.error('Ошибка при создании сервиса:', error);
        showNotification(`Ошибка создания: ${error.message}`, 'error');
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
}

// ==========================================
// 4. Удаление сервиса (DELETE /services/{name})
// ==========================================
async function deleteService(serviceName) {
    if (!confirm(`Вы уверены, что хотите удалить сервис "${serviceName}"?`)) {
        return;
    }

    try {
        const response = await fetch(`${API_BASE_URL}/services/${encodeURIComponent(serviceName)}`, {
            method: 'DELETE',
            headers: {
                'Accept': 'application/json'
            }
        });

        if (!response.ok) {
            throw new Error(`Ошибка сервера: ${response.status}`);
        }

        showNotification(`Сервис "${serviceName}" удален`, 'success');
        fetchServices(); // Обновляем список

    } catch (error) {
        console.error('Ошибка при удалении сервиса:', error);
        showNotification(`Не удалось удалить сервис: ${error.message}`, 'error');
    }
}

// ==========================================
// Вспомогательные функции (UI Utility)
// ==========================================

// Цвет статуса для таблицы
function getStatusColor(status) {
    switch ((status || '').toLowerCase()) {
        case 'running':
        case 'ready':
            return 'bg-green-500';
        case 'pending':
        case 'creating':
            return 'bg-yellow-500';
        case 'failed':
        case 'error':
            return 'bg-red-500';
        default:
            return 'bg-gray-400';
    }
}

// Уведомления (Toast Notification)
function showNotification(message, type = 'info') {
    const container = document.getElementById('notification-container') || createNotificationContainer();
    const notification = document.createElement('div');
    
    const bgColor = type === 'success' ? 'bg-green-600' : type === 'error' ? 'bg-red-600' : 'bg-blue-600';
    
    notification.className = `${bgColor} text-white px-4 py-3 rounded-lg shadow-lg mb-2 transition-all duration-300 opacity-100 flex items-center justify-between`;
    notification.innerHTML = `
        <span>${escapeHtml(message)}</span>
        <button onclick="this.parentElement.remove()" class="ml-4 font-bold">&times;</button>
    `;

    container.appendChild(notification);

    // Автоматическое удаление через 4 секунды
    setTimeout(() => {
        notification.classList.add('opacity-0');
        setTimeout(() => notification.remove(), 300);
    }, 4000);
}

function createNotificationContainer() {
    const container = document.createElement('div');
    container.id = 'notification-container';
    container.className = 'fixed bottom-5 right-5 z-50 flex flex-col max-w-sm';
    document.body.appendChild(container);
    return container;
}

// Закрытие модального окна (заглушка, если есть элемент на странице)
function closeModal() {
    const modal = document.getElementById('create-modal');
    if (modal) {
        modal.classList.add('hidden');
    }
}

// Безопасный экранирующий хелпер против XSS
function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
