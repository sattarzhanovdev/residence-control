import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { DoorCard } from '../components/DoorCard';
import type { RootStack } from '../nav';
import { useApp } from '../state';
import { colors, fonts, money, radius } from '../theme';
import { Body, ErrorText, Eyebrow, Icon, IconName, Screen, SectionTitle } from '../ui';

function Action({ icon, title, onPress, badge }: { icon: IconName; title: string; onPress: () => void; badge?: number }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => ({ flex: 1, alignItems: 'center', gap: 8, opacity: pressed ? 0.7 : 1 })}>
      <View style={{ width: 58, height: 58, borderRadius: 18, backgroundColor: colors.paper, borderWidth: 1, borderColor: colors.mist, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={26} />
        {badge ? (
          <View style={{ position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 }}>
            <Text style={{ color: '#fff', fontFamily: fonts.sansSemi, fontSize: 11 }}>{badge}</Text>
          </View>
        ) : null}
      </View>
      <Text style={{ fontFamily: fonts.sansMedium, fontSize: 12, color: colors.charcoal }}>{title}</Text>
    </Pressable>
  );
}

export default function HomeScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStack> & { navigate: (s: string) => void }>();
  const { resident, doors, due, refresh } = useApp();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  if (!resident) return null;

  const hour = new Date().getHours();
  const hello = hour < 5 ? 'Доброй ночи' : hour < 12 ? 'Доброе утро' : hour < 18 ? 'Добрый день' : 'Добрый вечер';
  const firstName = resident.name.split(/\s+/).slice(-1)[0];
  const initials = resident.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <Screen onRefresh={async () => { setRefreshing(true); setReloadKey((k) => k + 1); try { await refresh(); setError(null); } catch (e) { setError((e as Error).message); } setRefreshing(false); }} refreshing={refreshing}>
      {/* шапка */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, marginBottom: 20 }}>
        <View style={{ flex: 1 }}>
          <Eyebrow>Amanat Residence</Eyebrow>
          <Text style={{ fontFamily: fonts.serif, fontSize: 28, lineHeight: 34, color: colors.graphite, letterSpacing: -0.5 }}>{hello},{'\n'}{firstName}</Text>
        </View>
        <Pressable onPress={() => nav.navigate('Profile')} style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: colors.dusk, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: '#fff', fontFamily: fonts.sansSemi, fontSize: 16 }}>{initials}</Text>
        </Pressable>
      </View>

      {/* адрес */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 18 }}>
        <Icon name="location-outline" size={18} color={colors.ash} />
        <Body muted style={{ fontSize: 14 }}>Подъезд {resident.entrance}{resident.apartment ? ` · кв. ${resident.apartment}` : ''}{resident.floor !== null && resident.floor !== undefined ? ` · ${resident.floor} этаж` : ''}</Body>
      </View>

      {/* долг */}
      {due.count > 0 ? (
        <Pressable onPress={() => nav.navigate('Bills')} style={({ pressed }) => ({ backgroundColor: colors.cerulean, borderRadius: radius.surface, padding: 20, marginBottom: 6, opacity: pressed ? 0.9 : 1, flexDirection: 'row', alignItems: 'center', gap: 16 })}>
          <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="wallet-outline" size={24} color="#fff" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: fonts.sansMedium, fontSize: 13, color: '#d6ecf7' }}>К оплате · {due.count === 1 ? '1 счёт' : `${due.count} счёта`}</Text>
            <Text style={{ fontFamily: fonts.serif, fontSize: 30, lineHeight: 36, color: '#fff', letterSpacing: -0.6 }}>{money(due.amount)}</Text>
          </View>
          <Icon name="chevron-forward" size={22} color="#fff" />
        </Pressable>
      ) : null}

      {/* быстрые действия */}
      <View style={{ flexDirection: 'row', marginTop: 18, marginBottom: 4 }}>
        <Action icon="key-outline" title="Двери" onPress={() => nav.navigate('Doors')} />
        <Action icon="videocam-outline" title="Камеры" onPress={() => doors[0] && nav.navigate('Door', { door: doors[0] })} />
        <Action icon="wallet-outline" title="Счета" onPress={() => nav.navigate('Bills')} badge={due.count || undefined} />
        <Action icon="time-outline" title="История" onPress={() => nav.navigate('History')} />
      </View>

      <ErrorText>{error}</ErrorText>
      <SectionTitle action="Все" onAction={() => nav.navigate('Doors')}>Домофоны</SectionTitle>
      {doors.length ? (
        <View style={{ gap: 14 }}>
          {doors.map((d) => <DoorCard key={d.id} door={d} reloadKey={reloadKey} onPress={() => nav.navigate('Door', { door: d })} />)}
        </View>
      ) : <Body muted>Загружаю двери…</Body>}
    </Screen>
  );
}
