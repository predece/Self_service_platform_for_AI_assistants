import http from 'k6/http';
import { sleep } from 'k6';

export const options = {
  stages: [
    { duration: '2m', target: 3 },
    { duration: '5m', target: 8 },
    { duration: '2m', target: 0 },
  ],
};

const PROMPTS = [
  'Что такое Kubernetes одним предложением?',
  'Переведи "hello world" на французский.',
  'Назови три цвета.',
];

export default function () {
  const body = JSON.stringify({
    model: 'qwen2.5:0.5b',
    messages: [{ role: 'user', content: PROMPTS[Math.floor(Math.random() * PROMPTS.length)] }],
    max_tokens: 64,
  });
  http.post('http://localhost:8080/v1/chat/completions', body, {
    headers: { 'Content-Type': 'application/json' },
  });
  sleep(1);
}