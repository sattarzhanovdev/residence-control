// Звонок с домофона как настоящий звонок телефона: на iPhone — экран звонка iOS (CallKit, VoIP push),
// на Android — полноэкранный звонок с мелодией (FCM). В Expo Go и в вебе модуля нет — тогда null,
// и приложение показывает свой экран входящего звонка.
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type NativeCall = { callId: string; doorId?: string; doorName?: string; test?: string | boolean; action?: 'answer' | 'ring' };
export type PushToken = { token: string; platform: 'ios-voip' | 'android' };
type Sub = { remove(): void };

type AmanatCallModule = {
  getPushToken(): PushToken | null;                  // iPhone: VoIP-токен, если уже есть
  getPushTokenAsync?(): Promise<PushToken | null>;   // Android: токен FCM
  setAuth(api: string, token: string): void;         // для «Отклонить», когда приложение закрыто
  clearAuth(): void;
  showIncoming(call: NativeCall): void;
  endCall(callId: string): void;
  takeAnsweredCall(): NativeCall | null;             // ответили до того, как запустился JS
  requestPermissions(): Promise<boolean>;
  addListener(event: 'onAnswer', fn: (c: NativeCall) => void): Sub;
  addListener(event: 'onEnd', fn: (e: { callId: string }) => void): Sub;
  addListener(event: 'onToken', fn: (t: PushToken) => void): Sub;
};

export const nativeCalls: AmanatCallModule | null =
  Platform.OS === 'web' ? null : requireOptionalNativeModule<AmanatCallModule>('AmanatCall');

export async function pushToken(): Promise<PushToken | null> {
  if (!nativeCalls) return null;
  if (nativeCalls.getPushTokenAsync) return nativeCalls.getPushTokenAsync();
  return nativeCalls.getPushToken();
}
