// Живое видео и разговор с посетителем. Страница /app/live.html открывается внутри приложения (WebView):
// WebRTC и микрофон работают в системном браузерном движке без отдельной нативной библиотеки видео.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, View } from 'react-native';
import { WebView } from 'react-native-webview';
import * as Haptics from 'expo-haptics';
import { api } from '../api';
import type { StackProps } from '../nav';
import { useApp } from '../state';
import { colors } from '../theme';
import { Body, Button, Screen } from '../ui';

export default function LiveScreen({ route }: StackProps<'Live'>) {
  const { door, talk } = route.params;
  const { signOut } = useApp();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => { api.liveUrl(door.id, talk).then(setUrl); }, [door.id, talk]);

  // В веб-версии приложения (для проверки) открываем страницу видео в новой вкладке
  if (Platform.OS === 'web') {
    return (
      <Screen top={false}>
        <Body muted style={{ textAlign: 'center', marginVertical: 24 }}>Живое видео открывается в отдельной вкладке браузера.</Body>
        <Button title="Открыть видео" variant="fill" big icon="videocam" onPress={() => url && Linking.openURL(url)} disabled={!url} />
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
        let m: { type?: string } = {};
        try { m = JSON.parse(e.nativeEvent.data); } catch {}
        if (m.type === 'opened') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        if (m.type === 'unauthorized') signOut();
      }}
      renderLoading={() => <View style={{ flex: 1, backgroundColor: colors.dusk }} />}
    />
  );
}
