// Разговор с гостем у домофона: страница звонка с сервера (SIP по WebSocket, микрофон, видео с камеры)
// во встроенном браузере. Страница сама сообщает, когда разговор закончился или пора закрыть экран.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { nativeCalls } from '../../modules/amanat-call';
import { WebView } from 'react-native-webview';
import { api } from '../api';
import type { StackProps } from '../nav';
import { useApp } from '../state';

export default function TalkScreen({ route, navigation }: StackProps<'Talk'>) {
  const { call } = route.params;
  const { signOut, checkCall } = useApp();
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => { api.callPageUrl(call).then(setUri); }, [call]);
  // разговор идёт в приложении — снимаем звонок iOS/Android (звук и микрофон достаются странице разговора).
  // Пока телефон заблокирован, экран звонка iOS остаётся — снимаем, когда приложение на экране.
  useEffect(() => {
    if (!nativeCalls) return;
    const end = () => nativeCalls?.endCall(call.callId);
    if (AppState.currentState === 'active') end();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') end(); });
    return () => sub.remove();
  }, [call.callId]);

  const close = () => { checkCall(); if (navigation.canGoBack()) navigation.goBack(); };

  return (
    <View style={{ flex: 1, backgroundColor: '#0b0d12' }}>
      {uri ? (
        <WebView
          source={{ uri }}
          style={{ flex: 1, backgroundColor: '#0b0d12' }}
          originWhitelist={['https://*', 'http://*']}
          javaScriptEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          mediaCapturePermissionGrantType="grant"
          contentInsetAdjustmentBehavior="never"
          onMessage={(e) => {
            let m: { type?: string; connected?: boolean } = {};
            try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
            if (m.type === 'close') close();
            if (m.type === 'ended' && m.connected) setTimeout(close, 1500); // не соединились — текст ошибки остаётся на экране
            if (m.type === 'unauthorized') signOut();
          }}
        />
      ) : <ActivityIndicator color="#fff" style={{ flex: 1 }} />}
    </View>
  );
}
