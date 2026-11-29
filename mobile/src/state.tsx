// Общее состояние: вошедший житель, его двери, долг (значок на вкладке «Счета») и входящий звонок с домофона.
// Звонок приходит как звонок телефона (модуль amanat-call: CallKit на iPhone, полноэкранный звонок на Android);
// «Ответить» там открывает экран разговора. Без модуля (Expo Go, веб) — свой экран входящего звонка.
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState as RNAppState } from 'react-native';
import { nativeCalls, NativeCall, pushToken } from '../modules/amanat-call';
import { api, API_URL, CallInfo, Door, Resident, setUnauthorizedHandler, tokenStore } from './api';
import { navRef } from './nav';

const toCall = (c: NativeCall): CallInfo => ({ id: c.doorId || null, name: c.doorName || 'Домофон', callId: c.callId, test: c.test === true || c.test === '1' });
const toNative = (c: CallInfo): NativeCall => ({ callId: c.callId, doorId: c.id || '', doorName: c.name, test: c.test ? '1' : '0' });

// открыть разговор, как только навигация готова (приложение могли запустить ответом на звонок)
function openTalk(call: CallInfo, tries = 0) {
  if (navRef.isReady()) {
    const cur = navRef.getCurrentRoute();
    if (cur?.name === 'Talk' && (cur.params as { call?: CallInfo })?.call?.callId === call.callId) return;
    navRef.navigate('Talk', { call });
  } else if (tries < 50) setTimeout(() => openTalk(call, tries + 1), 100);
}

type Due = { count: number; amount: number };
type Ctx = {
  resident: Resident | null;
  doors: Door[];
  due: Due;
  ready: boolean;
  ringing: CallInfo | null;          // звонят прямо сейчас (и житель этот звонок ещё не закрыл)
  signIn: (r: Resident) => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  checkCall: () => Promise<void>;    // спросить сервер о звонке сейчас, не дожидаясь опроса
  dismissCall: (callId: string) => void;
};

const AppState = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppState);

const CALL_POLL = 3000; // пока приложение открыто — спрашиваем о звонке раз в 3 секунды

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [resident, setResident] = useState<Resident | null>(null);
  const [doors, setDoors] = useState<Door[]>([]);
  const [due, setDue] = useState<Due>({ count: 0, amount: 0 });
  const [ready, setReady] = useState(false);
  const [ringing, setRinging] = useState<CallInfo | null>(null);
  const dismissed = useRef(new Set<string>());
  const shown = useRef(new Set<string>());   // звонки, которые уже звонят как звонок телефона
  const pushTok = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const [me, d] = await Promise.all([api.me(), api.doors()]);
    setResident(me.resident); setDue(me.due); setDoors(d);
  }, []);

  const checkCall = useCallback(async () => {
    try {
      const r = await api.call();
      const ring = r.ringing && !dismissed.current.has(r.ringing.callId) ? r.ringing : null;
      if (nativeCalls) {
        // звонок телефона вместо своего экрана; push мог не дойти — показываем по опросу (дубль система отсеет)
        if (ring && !shown.current.has(ring.callId)) { shown.current.add(ring.callId); nativeCalls.showIncoming(toNative(ring)); }
        for (const id of shown.current) if (id !== ring?.callId) { nativeCalls.endCall(id); shown.current.delete(id); }
      } else setRinging(ring);
    } catch { /* нет связи — попробуем в следующий раз */ }
  }, []);
  const dismissCall = useCallback((callId: string) => {
    dismissed.current.add(callId); setRinging(null);
    nativeCalls?.endCall(callId);
  }, []);

  const signOut = useCallback(async () => {
    if (pushTok.current) { try { await api.pushUnregister(pushTok.current); } catch {} pushTok.current = null; }
    nativeCalls?.clearAuth();
    try { await api.logout(); } catch {}
    await tokenStore.clear();
    setResident(null); setDoors([]); setDue({ count: 0, amount: 0 }); setRinging(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { tokenStore.clear(); setResident(null); });
    (async () => {
      if (await tokenStore.get()) { try { await refresh(); } catch {} }
      setReady(true);
    })();
  }, [refresh]);

  // опрос звонка: только когда житель вошёл и приложение на экране
  useEffect(() => {
    if (!resident) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!timer) { checkCall(); timer = setInterval(checkCall, CALL_POLL); } };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    if (RNAppState.currentState === 'active') start();
    const sub = RNAppState.addEventListener('change', (s) => (s === 'active' ? start() : stop()));
    return () => { stop(); sub.remove(); };
  }, [resident, checkCall]);

  // звонок телефона: токен push на сервер, ответ → разговор, «Отклонить»/конец → убрать
  useEffect(() => {
    if (!resident || !nativeCalls) return;
    const nc = nativeCalls;
    const register = (t: { token: string; platform: string } | null) => {
      if (!t || t.token === pushTok.current) return;
      pushTok.current = t.token;
      api.pushRegister(t.token, t.platform).catch(() => { pushTok.current = null; });
    };
    const onAnswer = (c: NativeCall) => {
      if (!c?.callId) return;
      shown.current.delete(c.callId);
      if (c.action === 'ring') { dismissed.current.delete(c.callId); setRinging(toCall(c)); return; } // Android: экран входящего
      dismissed.current.add(c.callId); setRinging(null);
      openTalk(toCall(c));
    };
    const subs = [
      nc.addListener('onToken', register),
      nc.addListener('onAnswer', onAnswer),
      nc.addListener('onEnd', ({ callId }) => { shown.current.delete(callId); dismissed.current.add(callId); setRinging(null); }),
    ];
    (async () => {
      const token = await tokenStore.get();
      if (token) nc.setAuth(API_URL, token);
      await nc.requestPermissions().catch(() => false);
      register(await pushToken().catch(() => null));
      const answered = nc.takeAnsweredCall();
      if (answered) onAnswer(answered);
    })();
    return () => subs.forEach((x) => x.remove());
  }, [resident]);

  const signIn = useCallback((r: Resident) => { setResident(r); refresh().catch(() => {}); }, [refresh]);

  return (
    <AppState.Provider value={{ resident, doors, due, ready, ringing, signIn, signOut, refresh, checkCall, dismissCall }}>
      {children}
    </AppState.Provider>
  );
}
