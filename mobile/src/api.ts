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
export type HistoryItem = { at: string; door: string; ok: boolean; text?: string; source?: 'app' | 'device' };
export type Card = { cardNo: string; label: string };
export type Keys = {
  face: boolean; hasPin: boolean; validTo: string | null; active: boolean; maxCards: number; cards: Card[];
  sync: { total: number; ok: number; pending: number; error: number; conflict: number };
};
export type Features = { video: boolean; push: boolean; maxCards: number };
// звонок в квартиру (адресный, через наш SIP-сервер): id — домофон, callId — сам звонок
export type CallState = { ringing: { id: string; name: string; callId: string } | null; onCall: { id: string; name: string; callId: string } | null };

export const api = {
  config: () => request<{ name: string; providers: { id: string; title: string }[]; features?: Features }>('GET', '/api/app/config'),
  login: (phone: string, code: string) => request<{ token: string; resident: Resident }>('POST', '/api/app/login', { phone, code }),
  logout: () => request<{ ok: true }>('POST', '/api/app/logout'),
  me: () => request<{ resident: Resident; due: { count: number; amount: number }; keys?: Keys }>('GET', '/api/app/me'),

  // звонок в домофон своего подъезда
  call: () => request<CallState>('GET', '/api/app/call'),
  // отклонить звонок; opened — житель открыл дверь, не разговаривая (звонок завершится у всех в квартире)
  hangupCall: (callId: string, opened = false) => request<{ ok: true }>('POST', `/api/app/calls/${callId}/hangup`, { opened }),
  // страница разговора (WebView): SIP-соединение с домофоном через наш сервер
  async callUrl(callId: string, doorName = ''): Promise<string> {
    const token = await tokenStore.get();
    return `${API_URL}/app/call.html#call=${encodeURIComponent(callId)}&token=${token}&door=${encodeURIComponent(doorName)}`;
  },

  // ключи: чипы, Face ID, код на панели домофона
  addCard: (cardNo: string, label: string) => request<Keys>('POST', '/api/app/cards', { cardNo, label }),
  renameCard: (cardNo: string, label: string) => request<Keys>('PUT', `/api/app/cards/${encodeURIComponent(cardNo)}`, { label }),
  removeCard: (cardNo: string) => request<Keys>('DELETE', `/api/app/cards/${encodeURIComponent(cardNo)}`),
  captureCard: (doorId: string) => request<{ cardNo: string }>('POST', `/api/app/doors/${doorId}/capture-card`),
  setPin: (pin: string) => request<Keys>('PUT', '/api/app/pin', { pin }),
  removeFace: () => request<Keys>('DELETE', '/api/app/face'),
  async setFace(jpegUri: string): Promise<Keys> {
    const token = await tokenStore.get();
    const blob = await (await fetch(jpegUri)).blob();
    let res: Response;
    try {
      res = await fetch(`${API_URL}/api/app/face`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg' }, body: blob });
    } catch { throw new ApiError('Нет связи с сервером. Проверьте интернет', 0); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError((data as { error?: string }).error || `Ошибка ${res.status}`, res.status);
    return data as Keys;
  },

  // push-уведомления о звонке и удаление аккаунта
  registerPush: (token: string, platform: 'ios' | 'android') => request<{ ok: true; push: boolean }>('POST', '/api/app/push', { token, platform }),
  unregisterPush: (token: string) => request<{ ok: true }>('DELETE', '/api/app/push', { token }),
  deleteAccount: (face: boolean) => request<{ ok: true }>('DELETE', '/api/app/account', { face }),

  // адрес страницы живого видео (открывается в WebView). Токен — после «#», на сервер в адресе не уходит
  async liveUrl(doorId: string, talk = false): Promise<string> {
    const token = await tokenStore.get();
    return `${API_URL}/app/live.html#door=${encodeURIComponent(doorId)}&token=${token}${talk ? '&talk=1' : ''}`;
  },
  doors: () => request<Door[]>('GET', '/api/app/doors'),
  open: (id: string) => request<{ ok: true }>('POST', `/api/app/doors/${id}/open`),
  invoices: () => request<Invoice[]>('GET', '/api/app/invoices'),
  pay: (id: number, provider: string) => request<PayAction>('POST', `/api/app/invoices/${id}/pay`, { provider }),
  payment: (id: string) => request<PaymentStatus>('GET', `/api/app/payments/${id}`),
  history: () => request<HistoryItem[]>('GET', '/api/app/history'),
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
