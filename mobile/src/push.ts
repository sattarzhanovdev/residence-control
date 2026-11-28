// Push-уведомления «Звонят в домофон». Приложение отдаёт серверу нативный токен телефона
// (Firebase на Android, Apple Push на iPhone) — сервер присылает уведомление сам, без сторонних сервисов.
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { api } from './api';

const PUSH_KEY = 'amanat.push';
export type PushState = 'granted' | 'denied' | 'prompt' | 'unsupported';

// уведомление о звонке показываем и когда приложение открыто
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

export async function setupPush(ask: boolean): Promise<PushState> {
  if (Platform.OS === 'web') return 'unsupported';
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('calls', {
        name: 'Звонки в домофон', description: 'Когда звонят в домофон вашего подъезда',
        importance: Notifications.AndroidImportance.MAX, sound: 'default', vibrationPattern: [0, 400, 200, 400],
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      });
    }
    let perm = await Notifications.getPermissionsAsync();
    if (perm.status !== 'granted') {
      if (!ask) return perm.canAskAgain ? 'prompt' : 'denied';
      perm = await Notifications.requestPermissionsAsync();
    }
    if (perm.status !== 'granted') return 'denied';
    const t = await Notifications.getDevicePushTokenAsync();
    const token = String(t.data);
    await api.registerPush(token, Platform.OS === 'ios' ? 'ios' : 'android');
    await SecureStore.setItemAsync(PUSH_KEY, token);
    return 'granted';
  } catch {
    return 'unsupported';
  }
}

// при выходе и удалении аккаунта — чтобы уведомления не приходили на этот телефон
export async function forgetPush() {
  if (Platform.OS === 'web') return;
  try {
    const token = await SecureStore.getItemAsync(PUSH_KEY);
    if (token) await api.unregisterPush(token);
    await SecureStore.deleteItemAsync(PUSH_KEY);
  } catch {}
}

// нажали на уведомление о звонке (или оно пришло при открытом приложении)
export function onCallNotification(fn: () => void) {
  const a = Notifications.addNotificationReceivedListener((n) => { if (n.request.content.data?.type === 'call') fn(); });
  const b = Notifications.addNotificationResponseReceivedListener((r) => { if (r.notification.request.content.data?.type === 'call') fn(); });
  return () => { a.remove(); b.remove(); };
}
