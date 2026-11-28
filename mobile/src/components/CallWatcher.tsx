// Входящий звонок в домофон своего подъезда: экран поверх приложения с кнопками
// «Открыть дверь», «Ответить» (живое видео с микрофоном) и «Сбросить».
// Пока приложение открыто — спрашиваем сервер раз в 5 с (у сервера общий кэш, домофон не нагружается);
// когда закрыто — придёт push-уведомление, нажатие на него сразу проверяет звонок.
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, AppState, Image, Modal, Pressable, StyleSheet, Text, Vibration, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../api';
import type { RootStack } from '../nav';
import { onCallNotification } from '../push';
import { useApp } from '../state';
import { fonts } from '../theme';
import { Icon } from '../ui';

type Ring = { id: string; name: string; callId: string };

export default function CallWatcher() {
  const nav = useNavigation<NativeStackNavigationProp<RootStack>>();
  const insets = useSafeAreaInsets();
  const { resident } = useApp();
  const [ring, setRing] = useState<Ring | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const pulse = useRef(new Animated.Value(1)).current; // мигающий «Звонят в дверь…»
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
    const blink = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.35, duration: 700, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
    ]));
    blink.start();
    api.snapshot(ring.id).then(setShot).catch(() => {});
    return () => { Vibration.cancel(); blink.stop(); };
  }, [ring, pulse]);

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
      <StatusBar style="light" />
      <View style={{ flex: 1, backgroundColor: BG, paddingTop: insets.top + 20, paddingBottom: insets.bottom + 18, paddingHorizontal: 20 }}>
        {/* кто звонит */}
        <View style={{ alignItems: 'center', paddingBottom: 18 }}>
          <Text style={st.who}>ДОМОФОН</Text>
          <Text style={st.title} numberOfLines={1}>{ring?.name}</Text>
          <Animated.Text style={[st.status, { opacity: pulse }]}>Звонят в дверь…</Animated.Text>
        </View>

        {/* камера: занимает свободное место, но не выталкивает кнопки */}
        <View style={st.cam}>
          {shot ? <Image source={{ uri: shot }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
            : <View style={st.placeholder}><Icon name="videocam-outline" size={48} color="rgba(255,255,255,0.3)" /></View>}
        </View>
        {opened ? <Text style={st.note}>Дверь открыта</Text> : null}

        {/* действия — одной строкой, как на экране вызова телефона */}
        <View style={st.bar}>
          <Action title="Сбросить" bg="#e5484d" onPress={hangUp}>
            <MaterialCommunityIcons name="phone-hangup" size={30} color="#fff" />
          </Action>
          <Action title={opened ? 'Открыто' : 'Открыть'} bg={opened ? '#2f9e5b' : '#fff'} onPress={open}>
            <Icon name={opened ? 'checkmark' : 'lock-open-outline'} size={28} color={opened ? '#fff' : BG} />
          </Action>
          <Action title="Ответить" bg="#2f9e5b" onPress={answer}>
            <MaterialCommunityIcons name="phone" size={30} color="#fff" />
          </Action>
        </View>
        <Pressable onPress={() => close(true)} hitSlop={12} style={{ alignSelf: 'center', marginTop: 16, paddingVertical: 4 }}>
          <Text style={st.later}>Не сейчас</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const BG = '#0b0d12';

function Action({ title, bg, onPress, children }: { title: string; bg: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={title} style={{ flex: 1, alignItems: 'center', gap: 8 }}>
      {({ pressed }) => (
        <>
          <View style={[st.round, { backgroundColor: bg, transform: [{ scale: pressed ? 0.93 : 1 }] }]}>{children}</View>
          <Text style={st.label}>{title}</Text>
        </>
      )}
    </Pressable>
  );
}

const st = StyleSheet.create({
  who: { color: 'rgba(255,255,255,0.6)', fontFamily: fonts.sansMedium, fontSize: 12, letterSpacing: 0.8 },
  title: { color: '#fff', fontFamily: fonts.sansSemi, fontSize: 28, letterSpacing: -0.4, marginTop: 4 },
  status: { color: 'rgba(255,255,255,0.75)', fontFamily: fonts.sans, fontSize: 15, marginTop: 6 },
  cam: { flex: 1, minHeight: 160, maxHeight: 460, borderRadius: 24, overflow: 'hidden', backgroundColor: '#14171d' },
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  note: { color: '#5fd68a', fontFamily: fonts.sansMedium, fontSize: 15, textAlign: 'center', marginTop: 12 },
  bar: { flexDirection: 'row', paddingTop: 26 },
  round: { width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center' },
  label: { color: 'rgba(255,255,255,0.85)', fontFamily: fonts.sans, fontSize: 13 },
  later: { color: 'rgba(255,255,255,0.55)', fontFamily: fonts.sans, fontSize: 15 },
});
