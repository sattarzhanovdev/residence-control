import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Constants from 'expo-constants';
import React, { useState } from 'react';
import { api } from '../api';
import { Alert, Platform, Text, View } from 'react-native';
import type { RootStack } from '../nav';
import { useApp } from '../state';
import { colors, fonts } from '../theme';
import { Body, ListGroup, ListRow, Screen, SectionTitle } from '../ui';

const formatPhone = (p: string) => p.replace(/^\+996(\d{3})(\d{3})(\d{3})$/, '+996 $1 $2 $3');

export default function ProfileScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStack>>();
  const { resident, signOut, checkCall } = useApp();
  const [testing, setTesting] = useState(false);
  if (!resident) return null;
  const initials = resident.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  // тестовый звонок: сервер «позвонит» как домофон — экран звонка появится через секунду
  async function testCall() {
    if (testing) return;
    setTesting(true);
    try { await api.testCall(); await checkCall(); } catch (e) {
      const m = (e as Error).message;
      if (Platform.OS === 'web') globalThis.alert?.(m); else Alert.alert('Не получилось', m);
    }
    setTesting(false);
  }

  function logout() {
    if (Platform.OS === 'web') { if (globalThis.confirm?.('Выйти из аккаунта?')) signOut(); return; }
    Alert.alert('Выйти из аккаунта?', 'Чтобы войти снова, понадобится код или пароль.', [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Выйти', style: 'destructive', onPress: () => signOut() },
    ]);
  }

  return (
    <Screen>
      <View style={{ alignItems: 'center', paddingTop: 12, paddingBottom: 8 }}>
        <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.dusk, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: '#fff', fontFamily: fonts.serif, fontSize: 32 }}>{initials}</Text>
        </View>
        <Text style={{ fontFamily: fonts.serif, fontSize: 28, color: colors.graphite, marginTop: 14, letterSpacing: -0.5, textAlign: 'center' }}>{resident.name}</Text>
        <Body muted>{formatPhone(resident.phone)}</Body>
      </View>

      <SectionTitle>Моя квартира</SectionTitle>
      <ListGroup>
        <ListRow icon="business-outline" title="Подъезд" value={String(resident.entrance)} />
        <ListRow icon="home-outline" title="Квартира" value={resident.apartment || '—'} />
        <ListRow icon="layers-outline" title="Этаж" value={resident.floor !== null && resident.floor !== undefined ? String(resident.floor) : '—'} />
      </ListGroup>

      <SectionTitle>Звонки с домофона</SectionTitle>
      <ListGroup>
        <ListRow icon="call-outline" title={testing ? 'Звоню…' : 'Тестовый звонок'}
          subtitle="Проверить, что звонок дойдёт до телефона и вы услышите звук" onPress={testCall} />
      </ListGroup>

      <SectionTitle>Безопасность</SectionTitle>
      <ListGroup>
        <ListRow icon="time-outline" title="История открытий" onPress={() => nav.navigate('History')} />
        <ListRow icon="key-outline" title="Сменить пароль" subtitle="Вместо кода из управляющей компании" onPress={() => nav.navigate('Password')} />
      </ListGroup>

      <SectionTitle>Приложение</SectionTitle>
      <ListGroup>
        <ListRow icon="information-circle-outline" title="Версия" value={Constants.expoConfig?.version || '1.0.0'} />
        <ListRow icon="log-out-outline" title="Выйти из аккаунта" danger onPress={logout} chevron={false} />
      </ListGroup>
    </Screen>
  );
}
