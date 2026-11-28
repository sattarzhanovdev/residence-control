// Входящий звонок в домофон своего подъезда: экран поверх приложения с кнопками
// «Открыть дверь», «Ответить» (живое видео с микрофоном) и «Сбросить».
// Пока приложение открыто — спрашиваем сервер раз в 5 с (у сервера общий кэш, домофон не нагружается);
// когда закрыто — придёт push-уведомление, нажатие на него сразу проверяет звонок.
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Image, Modal, Pressable, Text, Vibration, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../api';
import type { RootStack } from '../nav';
import { onCallNotification } from '../push';
import { useApp } from '../state';
import { colors, fonts } from '../theme';
import { Icon, IconName } from '../ui';

type Ring = { id: string; name: string; callId: string };

export default function CallWatcher() {
  const nav = useNavigation<NativeStackNavigationProp<RootStack>>();
  const insets = useSafeAreaInsets();
  const { resident } = useApp();
  const [ring, setRing] = useState<Ring | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const ignore = useRef<string | null>(null); // «Не сейчас» — не показывать этот звонок снова

  const check = useCallback(async () => {
    if (!resident || AppState.currentState !== 'active') return;
    try {
      const s = await api.call();
      if (!s.ringing) { ignore.current = null; setRing(null); return; }
      if (ignore.current === s.ringing.callId) return;
      setRing((cur) => cur || s.ringing);
    } catch {}
  }, [resident]);

  useEffect(() => {
    if (!resident) return;
    check();
    const t = setInterval(check, 5000);
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') check(); });
    const off = onCallNotification(() => { ignore.current = null; check(); });
    return () => { clearInterval(t); sub.remove(); off(); };
  }, [resident, check]);

  // при звонке — вибрация и снимок с камеры
  useEffect(() => {
    if (!ring) { Vibration.cancel(); return; }
    setOpened(false); setShot(null);
    Vibration.vibrate([0, 500, 400, 500], true);
    api.snapshot(ring.id).then(setShot).catch(() => {});
    return () => Vibration.cancel();
  }, [ring]);

  const close = (later = false) => { if (later && ring) ignore.current = ring.callId; Vibration.cancel(); setRing(null); };

  // открыть, не разговаривая: звонок завершится у всех в квартире
  async function open() {
    if (!ring) return;
    try {
      await api.open(ring.id);
      setOpened(true); Vibration.cancel();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      ignore.current = ring.callId;
      api.hangupCall(ring.callId, true).catch(() => {});
      setTimeout(() => setRing(null), 1800);
    } catch {}
  }
  // ответить: страница разговора соединится с домофоном через наш SIP-сервер
  function answer() {
    if (!ring) return;
    const r = ring;
    close(true);
    nav.navigate('Call', { callId: r.callId, doorName: r.name });
  }
  function hangUp() {
    if (!ring) return;
    api.hangupCall(ring.callId).catch(() => {});
    close(true);
  }

  return (
    <Modal visible={!!ring} animationType="slide" onRequestClose={() => close(true)} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: colors.dusk, paddingTop: insets.top + 32, paddingBottom: insets.bottom + 16, paddingHorizontal: 20 }}>
        <Text style={{ color: 'rgba(255,255,255,0.7)', fontFamily: fonts.sansMedium, fontSize: 15, textAlign: 'center' }}>Звонят в домофон</Text>
        <Text style={{ color: '#fff', fontFamily: fonts.serif, fontSize: 32, textAlign: 'center', marginTop: 6 }}>{ring?.name}</Text>
        <View style={{ marginTop: 22, borderRadius: 22, overflow: 'hidden', aspectRatio: 4 / 3, backgroundColor: '#111' }}>
          {shot ? <Image source={{ uri: shot }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
        </View>
        <Pressable onPress={open} style={({ pressed }) => ({
          marginTop: 22, minHeight: 64, borderRadius: 18, backgroundColor: opened ? '#2f9e5b' : '#fff',
          alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10, opacity: pressed ? 0.85 : 1,
        })}>
          <Icon name={opened ? 'checkmark' : 'lock-open-outline'} size={22} color={opened ? '#fff' : colors.dusk} />
          <Text style={{ fontFamily: fonts.sansSemi, fontSize: 18, color: opened ? '#fff' : colors.dusk }}>{opened ? 'Дверь открыта' : 'Открыть дверь'}</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-around' }}>
          <RoundAction icon="call" rotate bg="#d8432f" title="Сбросить" onPress={hangUp} />
          <RoundAction icon="call" bg="#2f9e5b" title="Ответить" onPress={answer} />
        </View>
        <Pressable onPress={() => close(true)} hitSlop={10} style={{ alignSelf: 'center', marginTop: 18 }}>
          <Text style={{ color: 'rgba(255,255,255,0.6)', fontFamily: fonts.sans, fontSize: 15 }}>Не сейчас</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

function RoundAction({ icon, bg, title, onPress, rotate }: { icon: IconName; bg: string; title: string; onPress: () => void; rotate?: boolean }) {
  return (
    <Pressable onPress={onPress} style={{ alignItems: 'center', gap: 8 }}>
      <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', transform: rotate ? [{ rotate: '135deg' }] : [] }}>
        <Icon name={icon} size={30} color="#fff" />
      </View>
      <Text style={{ color: 'rgba(255,255,255,0.85)', fontFamily: fonts.sans, fontSize: 13 }}>{title}</Text>
    </Pressable>
  );
}
