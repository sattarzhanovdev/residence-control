// Общее состояние: вошедший житель, его двери и долг (для значка на вкладке «Счета»)
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, Door, Resident, setUnauthorizedHandler, tokenStore } from './api';
import { forgetPush, setupPush } from './push';

type Due = { count: number; amount: number };
type Ctx = {
  resident: Resident | null;
  doors: Door[];
  due: Due;
  ready: boolean;
  signIn: (r: Resident) => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
};

const AppState = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppState);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [resident, setResident] = useState<Resident | null>(null);
  const [doors, setDoors] = useState<Door[]>([]);
  const [due, setDue] = useState<Due>({ count: 0, amount: 0 });
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    const [me, d] = await Promise.all([api.me(), api.doors()]);
    setResident(me.resident); setDue(me.due); setDoors(d);
  }, []);

  const signOut = useCallback(async () => {
    await forgetPush();
    try { await api.logout(); } catch {}
    await tokenStore.clear();
    setResident(null); setDoors([]); setDue({ count: 0, amount: 0 });
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { tokenStore.clear(); setResident(null); });
    (async () => {
      if (await tokenStore.get()) { try { await refresh(); } catch {} }
      setReady(true);
    })();
  }, [refresh]);

  const signIn = useCallback((r: Resident) => { setResident(r); refresh().catch(() => {}); }, [refresh]);

  // уведомления о звонке: если разрешены — обновляем токен телефона на сервере при каждом входе
  useEffect(() => { if (resident) setupPush(false).catch(() => {}); }, [resident]);

  return <AppState.Provider value={{ resident, doors, due, ready, signIn, signOut, refresh }}>{children}</AppState.Provider>;
}
