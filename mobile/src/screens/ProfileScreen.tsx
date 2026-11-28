import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Constants from 'expo-constants';
import React, { useEffect, useState } from 'react';
import { Alert, Linking, Platform, Text, View } from 'react-native';
import { api, API_URL } from '../api';
import type { RootStack } from '../nav';
import { forgetPush, PushState, setupPush } from '../push';
import { useApp } from '../state';
import { colors, fonts } from '../theme';
import { Body, ListGroup, ListRow, Screen, SectionTitle } from '../ui';

const formatPhone = (p: string) => p.replace(/^\+996(\d{3})(\d{3})(\d{3})$/, '+996 $1 $2 $3');

export default function ProfileScreen() {
  const nav = useNavigation<NativeStackNavigationProp<RootStack>>();
  const { resident, signOut } = useApp();
  const [push, setPush] = useState<PushState>('unsupported');
  useEffect(() => { setupPush(false).then(setPush); }, []);
  if (!resident) return null;

  // Удаление аккаунта — обязательное требование App Store и Google Play
  function deleteAccount() {
    const go = async (face: boolean) => {
      try { await forgetPush(); await api.deleteAccount(face); } catch (e) { Alert.alert('Не удалось удалить', (e as Error).message); return; }
      await signOut();
    };
    const text = 'Удалятся вход в приложение, пароль, названия чипов и история. Войти снова можно будет по новому коду из управляющей компании. Чипы и код на домофоне остаются — ими управляет УК.';
    if (Platform.OS === 'web') { if (globalThis.confirm?.(`Удалить аккаунт?\n${text}`)) go(false); return; }
    Alert.alert('Удалить аккаунт?', text, [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Удалить и Face ID', style: 'destructive', onPress: () => go(true) },
      { text: 'Удалить', style: 'destructive', onPress: () => go(false) },
    ]);
  }
  const pushText = { granted: 'Включены', denied: 'Выключены в настройках телефона', prompt: 'Нажмите, чтобы включить', unsupported: 'Недоступны' }[push];
  const initials = resident.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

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

      <SectionTitle>Ключи и уведомления</SectionTitle>
      <ListGroup>
        <ListRow icon="scan-outline" title="Ключи" subtitle="Face ID, чипы и брелоки, код на домофоне" onPress={() => nav.navigate('Keys')} />
        <ListRow icon="notifications-outline" title="Уведомления о звонках" subtitle={pushText}
          onPress={push === 'unsupported' ? undefined : async () => {
            const s = await setupPush(true); setPush(s);
            if (s === 'denied') Linking.openSettings().catch(() => {});
          }} />
      </ListGroup>

      <SectionTitle>Безопасность</SectionTitle>
      <ListGroup>
        <ListRow icon="time-outline" title="История" onPress={() => nav.navigate('History')} />
        <ListRow icon="key-outline" title="Сменить пароль" subtitle="Вместо кода из управляющей компании" onPress={() => nav.navigate('Password')} />
      </ListGroup>

      <SectionTitle>Приложение</SectionTitle>
      <ListGroup>
        <ListRow icon="information-circle-outline" title="Версия" value={Constants.expoConfig?.version || '1.0.0'} />
        <ListRow icon="document-text-outline" title="Политика конфиденциальности" onPress={() => Linking.openURL(`${API_URL}/privacy.html`)} />
        <ListRow icon="log-out-outline" title="Выйти из аккаунта" danger onPress={logout} chevron={false} />
        <ListRow icon="trash-outline" title="Удалить аккаунт" danger onPress={deleteAccount} chevron={false} />
      </ListGroup>
    </Screen>
  );
}
