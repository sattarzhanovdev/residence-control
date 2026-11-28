// Разговор с гостем у домофона: страница /app/call.html внутри приложения (WebView).
// Голос и видео идут через наш SIP-сервер, звонок адресный — в квартиру жителя.
import * as Haptics from 'expo-haptics';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { api } from '../api';
import type { StackProps } from '../nav';
import { useApp } from '../state';
import { Body, Button, Screen } from '../ui';

export default function CallScreen({ route, navigation }: StackProps<'Call'>) {
  const { callId } = route.params;
  const { signOut } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { api.callUrl(callId).then(setUrl); }, [callId]);

  if (Platform.OS === 'web') {
    return (
      <Screen top={false}>
        <Body muted style={{ textAlign: 'center', marginVertical: 24 }}>Разговор открывается в отдельной вкладке браузера.</Body>
        <Button title="Открыть разговор" variant="fill" big icon="call" onPress={() => url && Linking.openURL(url)} disabled={!url} />
      </Screen>
    );
  }
  if (!url) return <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color="#fff" /></View>;
  return (
    <WebView
      source={{ uri: url }}
      style={{ flex: 1, backgroundColor: '#000' }}
      containerStyle={{ backgroundColor: '#000' }}
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      mediaCapturePermissionGrantType="grant"
      javaScriptEnabled
      originWhitelist={['https://*', 'http://*']}
      onMessage={(e) => {
        let m: { type?: string; connected?: boolean } = {};
        try { m = JSON.parse(e.nativeEvent.data); } catch {}
        if (m.type === 'opened') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        if (m.type === 'connected') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        // разговор был — закрываем экран сами; не соединилось — оставляем текст ошибки, житель закроет «Назад»
        if (m.type === 'ended' && m.connected) setTimeout(() => navigation.canGoBack() && navigation.goBack(), 1500);
        if (m.type === 'unauthorized') signOut();
      }}
    />
  );
}
