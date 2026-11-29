// Экран домофона: сразу живое видео с камеры (со звуком, «Говорить» и «Открыть»), ниже — мои открытия этой двери.
// Видео — страница сервера live.html во встроенном браузере: WebRTC через go2rtc, без снимков.
import { useIsFocused } from '@react-navigation/native';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { api, HistoryItem } from '../api';
import { doorSubtitle } from '../components/DoorRow';
import type { StackProps } from '../nav';
import { useApp } from '../state';
import { colors, radius } from '../theme';
import { ListGroup, ListRow, SectionTitle } from '../ui';

export default function DoorScreen({ route }: StackProps<'Door'>) {
  const { door } = route.params;
  const { signOut } = useApp();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [uri, setUri] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [opened, setOpened] = useState(0);

  useEffect(() => { api.livePageUrl(door.id).then(setUri); }, [door.id]);
  useEffect(() => {
    api.history().then((h) => setHistory(h.filter((x) => x.door === door.name).slice(0, 5))).catch(() => {});
  }, [door.name, opened]);

  // видео с кнопками занимает большую часть экрана; в альбомной ориентации — почти весь
  const videoH = Math.round(width > height ? height - insets.bottom - 70 : Math.min(height * 0.66, width * 1.35));

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.parchment }} contentContainerStyle={{ padding: 12, paddingBottom: insets.bottom + 24 }}>
      <View style={{ height: videoH, borderRadius: radius.surface, overflow: 'hidden', backgroundColor: '#000' }}>
        {/* уходим с экрана — WebView выгружается, трансляция с домофона останавливается */}
        {uri && focused ? (
          <WebView
            source={{ uri }}
            style={{ flex: 1, backgroundColor: '#000' }}
            originWhitelist={['https://*', 'http://*']}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            mediaCapturePermissionGrantType="grant"
            scrollEnabled={false}
            onMessage={(e) => {
              let m: { type?: string } = {};
              try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
              if (m.type === 'opened') setOpened((n) => n + 1);
              if (m.type === 'unauthorized') signOut();
            }}
          />
        ) : <ActivityIndicator color="#fff" style={{ flex: 1 }} />}
      </View>

      <SectionTitle>О двери</SectionTitle>
      <ListGroup>
        <ListRow icon={door.kind === 'gate' ? 'exit-outline' : 'business-outline'} title={door.name} subtitle={doorSubtitle(door)} />
      </ListGroup>

      <SectionTitle>Мои открытия</SectionTitle>
      <ListGroup>
        {history.length ? history.map((h, i) => (
          <ListRow key={i} icon={h.ok ? 'checkmark-circle' : 'close-circle'} iconColor={h.ok ? colors.cerulean : colors.danger}
            title={h.ok ? 'Открыто' : 'Не открылась'}
            value={new Date(h.at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} />
        )) : <ListRow icon="time-outline" title="Пока не открывали" subtitle="Здесь появятся ваши открытия этой двери" />}
      </ListGroup>
    </ScrollView>
  );
}
