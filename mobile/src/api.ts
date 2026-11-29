// Клиент API жителей Amanat Residence.
// Адрес сервера: EXPO_PUBLIC_API_URL (при сборке) или extra.apiUrl в app.json.
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export const API_URL: string = (
  process.env.EXPO_PUBLIC_API_URL ||
  (Constants.expoConfig?.extra as { apiUrl?: string } | undefined)?.apiUrl ||
  'http://localhost:8090'
).replace(/\/$/, '');

const TOKEN_KEY = 'amanat.token';

// Токен — в защищённом хранилище телефона; в веб-версии (для проверки) — в localStorage
export const tokenStore = {
  async get(): Promise<string | null> {
    if (Platform.OS === 'web') return globalThis.localStorage?.getItem(TOKEN_KEY) ?? null;
    return SecureStore.getItemAsync(TOKEN_KEY);
  },
  async set(t: string) {
    if (Platform.OS === 'web') return globalThis.localStorage?.setItem(TOKEN_KEY, t);
    return SecureStore.setItemAsync(TOKEN_KEY, t);
  },
  async clear() {
    if (Platform.OS === 'web') return globalThis.localStorage?.removeItem(TOKEN_KEY);
    return SecureStore.deleteItemAsync(TOKEN_KEY);
  },
};

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = await tokenStore.get();
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Нет связи с сервером. Проверьте интернет', 0);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/app/login') onUnauthorized();
  if (!res.ok) throw new ApiError((data as { error?: string }).error || `Ошибка ${res.status}`, res.status);
  return data as T;
}

// ---- типы ----
export type Resident = { id: number; name: string; phone: string; entrance: number; apartment: string | null; floor: number | null };
export type Door = { id: string; name: string; kind: 'entrance' | 'gate'; entrance: number | null };
export type Invoice = {
  id: number; number: string; title: string; amount: number; period: string | null; dueDate: string | null;
  status: 'unpaid' | 'paid' | 'cancelled'; overdue: boolean; paidAt: string | null; createdAt: string;
};
export type PayAction = { paymentId: string; action: { type: 'redirect' | 'qr'; url?: string; qr?: string } };
export type PaymentStatus = { id: string; status: 'pending' | 'succeeded' | 'failed' | 'cancelled'; amount: number };
export type HistoryItem = { at: string; door: string; ok: boolean };
// звонок с домофона: id — дверь (домофон), callId — сам звонок; test — проверочный звонок из профиля
export type CallInfo = { id: string | null; name: string; callId: string; test?: boolean };

export const api = {
  config: () => request<{ name: string; providers: { id: string; title: string }[] }>('GET', '/api/app/config'),
  login: (phone: string, code: string) => request<{ token: string; resident: Resident }>('POST', '/api/app/login', { phone, code }),
  logout: () => request<{ ok: true }>('POST', '/api/app/logout'),
  me: () => request<{ resident: Resident; due: { count: number; amount: number } }>('GET', '/api/app/me'),
  doors: () => request<Door[]>('GET', '/api/app/doors'),
  open: (id: string) => request<{ ok: true }>('POST', `/api/app/doors/${id}/open`),
  invoices: () => request<Invoice[]>('GET', '/api/app/invoices'),
  pay: (id: number, provider: string) => request<PayAction>('POST', `/api/app/invoices/${id}/pay`, { provider }),
  payment: (id: string) => request<PaymentStatus>('GET', `/api/app/payments/${id}`),
  history: () => request<HistoryItem[]>('GET', '/api/app/history'),
  call: () => request<{ ringing: CallInfo | null; onCall: CallInfo | null }>('GET', '/api/app/call'),
  hangup: (callId: string, opened = false) => request<{ ok: true }>('POST', `/api/app/calls/${callId}/hangup`, opened ? { opened: true } : {}),
  testCall: () => request<{ call: { id: string } }>('POST', '/api/app/call/test'),
  pushRegister: (token: string, platform: string) => request<{ ok: true }>('POST', '/api/app/push', { token, platform }),
  pushUnregister: (token: string) => request<{ ok: true }>('DELETE', '/api/app/push', { token }),
  // страница разговора (SIP, микрофон, видео) — та же, что у веб-приложения; открываем её во встроенном браузере
  async callPageUrl(c: CallInfo): Promise<string> {
    const token = (await tokenStore.get()) || '';
    return `${API_URL}/app/call.html#call=${encodeURIComponent(c.callId)}&token=${encodeURIComponent(token)}&door=${encodeURIComponent(c.name)}`;
  },
  // живое видео с домофона (WebRTC через сервер) + «Говорить» и «Открыть» — страница сервера во встроенном браузере
  async livePageUrl(doorId: string): Promise<string> {
    const token = (await tokenStore.get()) || '';
    return `${API_URL}/app/live.html#door=${encodeURIComponent(doorId)}&token=${encodeURIComponent(token)}`;
  },
  changePassword: (current: string, next: string) => request<{ ok: true }>('POST', '/api/app/password', { current, next }),

  // снимок камеры — как data: URI (работает и на телефоне, и в вебе)
  async snapshot(id: string): Promise<string> {
    const token = await tokenStore.get();
    const res = await fetch(`${API_URL}/api/app/doors/${id}/snapshot`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new ApiError('Камера недоступна', res.status);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new ApiError('Не удалось загрузить снимок', 0));
      r.readAsDataURL(blob);
    });
  },
};
