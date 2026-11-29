// Входящий звонок с домофона — поверх любого экрана: снимок камеры, «Открыть дверь», «Ответить», «Отклонить».
// Ответ открывает экран разговора (SIP через страницу звонка). Тестовый звонок дверь не открывает.
import * as Haptics from 'expo-haptics';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, CallInfo } from '../api';
import { navRef } from '../nav';
import { useApp } from '../state';
import { fonts, radius } from '../theme';
import { Icon, IconName } from '../ui';

function RoundButton({ icon, label, bg, onPress, busy }: { icon: IconName; label: string; bg: string; onPress: () => void; busy?: boolean }) {
  return (
    <View style={{ alignItems: 'center', gap: 10, width: 96 }}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
        style={({ pressed }) => ({ width: 72, height: 72, borderRadius: 36, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.94 : 1 }] })}>
        {busy ? <ActivityIndicator color="#fff" /> : <Icon name={icon} size={30} color="#fff" />}
      </Pressable>
      <Text style={{ color: '#e6e9ee', fontFamily: fonts.sansMedium, fontSize: 13, textAlign: 'center' }}>{label}</Text>
    </View>
  );
}

export function IncomingCall() {
  const { ringing, dismissCall, checkCall } = useApp();
  const insets = useSafeAreaInsets();
  const [call, setCall] = useState<CallInfo | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  // держим последний звонок, пока экран открыт (чтобы не мигал между опросами)
  useEffect(() => {
    if (ringing && ringing.callId !== call?.callId) { setCall(ringing); setShot(null); setNote(null); }
    if (!ringing) setCall(null);
  }, [ringing]); // eslint-disable-line react-hooks/exhaustive-deps

  // снимок с камеры домофона
  useEffect(() => {
    if (!call?.id) return;
    let alive = true;
    api.snapshot(call.id).then((s) => alive && setShot(s)).catch(() => {});
    return () => { alive = false; };
  }, [call?.id, call?.callId]);

  // «звонок»: вибрация каждые 2 секунды
  useEffect(() => {
    if (!call || Platform.OS === 'web') return;
    const buzz = () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    buzz();
    const t = setInterval(buzz, 2000);
    return () => clearInterval(t);
  }, [call?.callId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!call) return null;
  const close = () => dismissCall(call.callId);

  async function decline() {
    close();
    api.hangup(call!.callId).catch(() => {});
  }
  function answer() {
    close();
    if (navRef.isReady()) navRef.navigate('Talk', { call: call! });
  }
  async function open() {
    if (call!.test) { setNote('Это тестовый звонок — дверь не открывается'); return; }
    if (!call!.id || opening) return;
    setOpening(true); setNote(null);
    try {
      await api.open(call!.id);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setNote('Дверь открыта');
      api.hangup(call!.callId, true).catch(() => {});
      setTimeout(() => { close(); checkCall(); }, 1500);
    } catch (e) { setNote((e as Error).message); }
    setOpening(false);
  }

  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#0f1218', paddingTop: insets.top + 24, paddingBottom: insets.bottom + 28, paddingHorizontal: 20 }}>
      <View style={{ alignItems: 'center' }}>
        <Text style={{ color: '#9aa3b2', fontFamily: fonts.sansMedium, fontSize: 13, letterSpacing: 1.2, textTransform: 'uppercase' }}>
          {call.test ? 'Тестовый звонок' : 'Звонят в домофон'}
        </Text>
        <Text style={{ color: '#fff', fontFamily: fonts.serif, fontSize: 32, marginTop: 8, textAlign: 'center' }} numberOfLines={2}>{call.name}</Text>
      </View>

      <View style={{ flex: 1, justifyContent: 'center', width: '100%', maxWidth: 560, alignSelf: 'center' }}>
        <View style={{ borderRadius: radius.surface, overflow: 'hidden', backgroundColor: '#1a1e26', aspectRatio: 4 / 3 }}>
          {shot ? <Image source={{ uri: shot }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
            : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color="#fff" /></View>}
        </View>
        <Text style={{ color: note ? '#fff' : '#9aa3b2', fontFamily: fonts.sans, fontSize: 14, textAlign: 'center', marginTop: 14, minHeight: 20 }}>
          {note || (call.test ? 'Нажмите «Ответить» — увидите и услышите домофон вживую' : 'Снимок с камеры домофона')}
        </Text>
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'space-around', width: '100%', maxWidth: 420, alignSelf: 'center' }}>
        <RoundButton icon="close" label="Отклонить" bg="#c0392b" onPress={decline} />
        <RoundButton icon="lock-open" label="Открыть дверь" bg="#3a4150" onPress={open} busy={opening} />
        <RoundButton icon="call" label="Ответить" bg="#1f9d55" onPress={answer} />
      </View>
    </View>
  );
}
