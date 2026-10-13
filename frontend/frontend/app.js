const API_BASE_URL = 'http://localhost:8000/api/v1';

document.addEventListener('DOMContentLoaded', fetchServices);

async function fetchServices() {
    try {
        const response = await fetch(`${API_BASE_URL}/services`);
        if (!response.ok) throw new Error('Ошибка получения данных');
        const services = await response.json();
        renderServicesTable(services);
    } catch (error) {
        console.warn('API недоступен, отображаем тестовые данные:', error);
        renderServicesTable([
            {
                serviceName: 'demo-llama-service',
                modelName: 'llama3.2:1b',
                engine: 'ollama',
                replicas: 1,
                status: 'Running',
                endpoint: 'http://demo-llama-service.default.svc.cluster.local:11434'
            }
        ]);
    }
}

function renderServicesTable(services) {
    const tbody = document.getElementById('services-list');
    
    if (!services || services.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="text-center py-6 text-gray-400">Нет активных сервисов</td></tr>`;
        return;
    }

    tbody.innerHTML = services.map(svc => `
        <tr class="hover:bg-slate-50">
            <td class="py-3 px-4 font-medium text-gray-900">${svc.serviceName}</td>
            <td class="py-3 px-4">${svc.modelName}</td>
            <td class="py-3 px-4"><span class="uppercase text-xs font-semibold px-2 py-0.5 bg-gray-100 rounded">${svc.engine}</span></td>
            <td class="py-3 px-4">${svc.replicas}</td>
            <td class="py-3 px-4">${getStatusBadge(svc.status)}</td>
            <td class="py-3 px-4 font-mono text-xs text-blue-600">${svc.endpoint || '—'}</td>
            <td class="py-3 px-4 text-right">
                <button onclick="deleteService('${svc.serviceName}')" class="text-red-500 hover:text-red-700 font-medium text-xs">Удалить</button>
            </td>
        </tr>
    `).join('');
}

function getStatusBadge(status) {
    switch (status) {
        case 'Running':
            return `<span class="bg-green-100 text-green-700 text-xs px-2.5 py-1 rounded-full font-medium">● Running</span>`;
        case 'Pending':
            return `<span class="bg-yellow-100 text-yellow-700 text-xs px-2.5 py-1 rounded-full font-medium">⏳ Pending</span>`;
        default:
            return `<span class="bg-red-100 text-red-700 text-xs px-2.5 py-1 rounded-full font-medium">✖ Failed</span>`;
    }
}

async function handleCreateService(event) {
    event.preventDefault();
    
    const payload = {
        serviceName: document.getElementById('serviceName').value,
        modelName: document.getElementById('modelName').value,
        engine: document.querySelector('input[name="engine"]:checked').value,
        replicas: parseInt(document.getElementById('replicas').value),
        memory: document.getElementById('memory').value
    };

    try {
        const response = await fetch(`${API_BASE_URL}/services`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (response.ok) {
            closeModal();
            fetchServices();
        } else {
            alert('Ошибка при создании сервиса');
        }
    } catch (error) {
        alert('Ошибка соединения с бэкендом');
    }
}

async function deleteService(serviceName) {
    if (!confirm(`Удалить сервис ${serviceName}?`)) return;

    try {
        await fetch(`${API_BASE_URL}/services/${serviceName}`, { method: 'DELETE' });
        fetchServices();
    } catch (error) {
        alert('Ошибка при удалении');
    }
}

function openModal() { document.getElementById('modal').classList.remove('hidden'); }
function closeModal() { document.getElementById('modal').classList.add('hidden'); }
