// Same origin as the page: Express serves both in production, Vite proxies /api in dev.
const API_BASE = '/api';
const TOKEN_KEY = 'ledger_token';

let unauthorizedHandler = null;

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const authToken = token ?? getStoredToken();
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) {
    return null;
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 401 && authToken && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(res.status, data?.message || `Request failed (${res.status})`);
  }

  return data;
}

function buildQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      search.set(key, String(value).trim());
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export const authApi = {
  signup: (payload) => apiRequest('/auth/signup', { method: 'POST', body: payload }),
  login: (payload) => apiRequest('/auth/login', { method: 'POST', body: payload }),
  me: (token) => apiRequest('/auth/me', { token }),
};

export const lookupApi = {
  categories: () => apiRequest('/categories'),
  merchants: () => apiRequest('/merchants'),
  createMerchant: (name) => apiRequest('/merchants', { method: 'POST', body: { name } }),
  paymentMethods: () => apiRequest('/payment-methods'),
};

export const expensesApi = {
  list: (filters) => apiRequest(`/expenses${buildQuery(filters)}`),
  get: (id) => apiRequest(`/expenses/${id}`),
  create: (payload) => apiRequest('/expenses', { method: 'POST', body: payload }),
  update: (id, payload) => apiRequest(`/expenses/${id}`, { method: 'PUT', body: payload }),
  remove: (id) => apiRequest(`/expenses/${id}`, { method: 'DELETE' }),
  summary: (filters) => apiRequest(`/summary${buildQuery(filters)}`),
  listTags: (id) => apiRequest(`/expenses/${id}/tags`),
  addTag: (id, tag_id) => apiRequest(`/expenses/${id}/tags`, { method: 'POST', body: { tag_id } }),
  removeTag: (id, tagId) => apiRequest(`/expenses/${id}/tags/${tagId}`, { method: 'DELETE' }),
};

export const tagsApi = {
  list: () => apiRequest('/tags'),
  create: (name) => apiRequest('/tags', { method: 'POST', body: { name } }),
  update: (id, name) => apiRequest(`/tags/${id}`, { method: 'PUT', body: { name } }),
  remove: (id) => apiRequest(`/tags/${id}`, { method: 'DELETE' }),
};

export const budgetsApi = {
  list: () => apiRequest('/budgets'),
  create: (payload) => apiRequest('/budgets', { method: 'POST', body: payload }),
  update: (id, payload) => apiRequest(`/budgets/${id}`, { method: 'PUT', body: payload }),
  remove: (id) => apiRequest(`/budgets/${id}`, { method: 'DELETE' }),
};

export const recurringApi = {
  list: () => apiRequest('/recurring-expenses'),
  create: (payload) => apiRequest('/recurring-expenses', { method: 'POST', body: payload }),
  update: (id, payload) => apiRequest(`/recurring-expenses/${id}`, { method: 'PUT', body: payload }),
  remove: (id) => apiRequest(`/recurring-expenses/${id}`, { method: 'DELETE' }),
};

