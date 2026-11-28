// Ключи жителя: Face ID, чипы и брелоки, код на панели домофона.
// Всё, что житель меняет здесь, сервер сам записывает на домофоны его подъезда и на калитки.
import * as Haptics from 'expo-haptics';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Text, View } from 'react-native';
import { api, Card, Keys } from '../api';
import { useApp } from '../state';
import { colors, fonts } from '../theme';
import { Body, Button, Card as Box, ErrorText, Field, IconCircle, ListGroup, ListRow, Screen, SectionTitle } from '../ui';

const ask = (title: string, text: string, ok: string, onOk: () => void) => {
  if (Platform.OS === 'web') { if (globalThis.confirm?.(`${title}\n${text}`)) onOk(); return; }
  Alert.alert(title, text, [{ text: 'Отмена', style: 'cancel' }, { text: ok, style: 'destructive', onPress: onOk }]);
};
const mask = (no: string) => (no.length > 6 ? `•••• ${no.slice(-4)}` : no);
const weakPin = (p: string) => /^(\d)\1+$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p);

export default function KeysScreen() {
  const { doors } = useApp();
  const [keys, setKeys] = useState<Keys | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [cardNo, setCardNo] = useState('');
  const [label, setLabel] = useState('');
  const [edit, setEdit] = useState<Card | null>(null);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const entrance = doors.find((d) => d.kind === 'entrance');

  const load = useCallback(async () => {
    try { const me = await api.me(); setKeys(me.keys || null); setError(null); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function run(what: string, fn: () => Promise<Keys | void>, done?: string) {
    setBusy(what); setError(null);
    try {
      const k = await fn();
      if (k) setKeys(k);
      if (done) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      return true;
    } catch (e) { setError((e as Error).message); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {}); return false; }
    finally { setBusy(null); }
  }

  // ---- Face ID ----
  async function pickFace(source: 'camera' | 'library') {
    const perm = source === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { setError('Нет доступа к камере или фото — разрешите его в настройках телефона'); return; }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, aspect: [3, 4], quality: 0.9 };
    const res = source === 'camera'
      ? await ImagePicker.launchCameraAsync({ ...opts, cameraType: ImagePicker.CameraType.front })
      : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled || !res.assets[0]) return;
    await run('face', async () => {
      // домофону нужно небольшое фото: 640 px, JPEG
      const ctx = ImageManipulator.manipulate(res.assets[0].uri);
      ctx.resize({ width: 640 });
      const img = await ctx.renderAsync();
      const out = await img.saveAsync({ compress: 0.85, format: SaveFormat.JPEG });
      return api.setFace(out.uri);
    }, 'ok');
  }

  // ---- чипы ----
  async function captureCard() {
    if (!entrance) return;
    await run('capture', async () => {
      const r = await api.captureCard(entrance.id);
      setCardNo(r.cardNo);
    }, 'ok');
  }
  async function addCard() {
    const no = cardNo.replace(/\s/g, '');
    if (!/^[0-9A-Za-z]{1,32}$/.test(no)) { setError('Номер чипа: только цифры и латинские буквы'); return; }
    if (await run('add', () => api.addCard(no, label.trim()), 'ok')) { setCardNo(''); setLabel(''); }
  }

  if (!keys) {
    return <Screen>{error ? <ErrorText>{error}</ErrorText> : <ActivityIndicator style={{ marginTop: 40 }} color={colors.ash} />}</Screen>;
  }
  const syncing = keys.sync.pending > 0 || keys.sync.error > 0;

  return (
    <Screen top={false} onRefresh={load}>
      {syncing ? <Body muted style={{ marginBottom: 8 }}>Изменения записываются на домофоны подъезда и калитки…</Body> : null}
      <ErrorText>{error}</ErrorText>

      <SectionTitle>Face ID</SectionTitle>
      <Box style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <IconCircle name="scan-outline" size={52} bg={keys.face ? colors.linen : colors.linen} color={keys.face ? colors.cerulean : colors.ash} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: fonts.sansSemi, fontSize: 16, color: colors.graphite }}>{keys.face ? 'Face ID включён' : 'Face ID не настроен'}</Text>
          <Body muted style={{ fontSize: 13 }}>{keys.face ? 'Двери подъезда и калитки откроются, когда домофон узнает ваше лицо.' : 'Фото анфас, лицо крупно, хороший свет, без очков и маски.'}</Body>
        </View>
      </Box>
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
        <Button style={{ flex: 1 }} variant="fill" icon="camera-outline" title={keys.face ? 'Переснять' : 'Селфи'} loading={busy === 'face'} onPress={() => pickFace('camera')} />
        <Button style={{ flex: 1 }} icon="images-outline" title="Из галереи" disabled={!!busy} onPress={() => pickFace('library')} />
      </View>
      {keys.face ? <Button style={{ marginTop: 8 }} variant="danger" title="Отключить Face ID" disabled={!!busy}
        onPress={() => ask('Отключить Face ID?', 'Домофоны перестанут узнавать ваше лицо.', 'Отключить', () => run('face-off', api.removeFace))} /> : null}

      <SectionTitle>{`Чипы и брелоки · ${keys.cards.length} из ${keys.maxCards}`}</SectionTitle>
      <ListGroup>
        {keys.cards.length ? keys.cards.map((c) => (
          <ListRow key={c.cardNo} icon="radio-outline" title={c.label || 'Чип'} subtitle={mask(c.cardNo)} onPress={() => { setEdit(c); setLabel(c.label); }} />
        )) : <ListRow icon="radio-outline" title="Чипов пока нет" subtitle="Добавьте чип или брелок ниже" />}
      </ListGroup>

      {edit ? (
        <Box style={{ marginTop: 12 }}>
          <Text style={{ fontFamily: fonts.sansSemi, fontSize: 15, color: colors.graphite, marginBottom: 10 }}>{`Чип № ${edit.cardNo}`}</Text>
          <Field label="Название" value={label} onChangeText={setLabel} maxLength={40} placeholder="Например: Брелок на ключах" />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button style={{ flex: 1 }} variant="fill" title="Сохранить" loading={busy === 'rename'}
              onPress={async () => { if (await run('rename', () => api.renameCard(edit.cardNo, label.trim()))) { setEdit(null); setLabel(''); } }} />
            <Button style={{ flex: 1 }} variant="danger" title="Удалить" disabled={!!busy}
              onPress={() => ask('Удалить чип?', 'Он перестанет открывать двери.', 'Удалить', async () => { if (await run('remove', () => api.removeCard(edit.cardNo))) { setEdit(null); setLabel(''); } })} />
          </View>
          <Button style={{ marginTop: 8 }} variant="ghost" title="Отмена" onPress={() => { setEdit(null); setLabel(''); }} />
        </Box>
      ) : keys.cards.length < keys.maxCards ? (
        <Box style={{ marginTop: 12 }}>
          <Text style={{ fontFamily: fonts.sansSemi, fontSize: 15, color: colors.graphite, marginBottom: 4 }}>Добавить чип</Text>
          <Body muted style={{ fontSize: 13, marginBottom: 12 }}>Стоите у двери подъезда — нажмите «Считать» и приложите чип к считывателю. Или перепишите номер с карты.</Body>
          {entrance ? <Button icon="radio-outline" title={busy === 'capture' ? 'Приложите чип к домофону…' : 'Считать с домофона'} loading={busy === 'capture'}
            disabled={!!busy && busy !== 'capture'} onPress={captureCard} style={{ marginBottom: 14 }} /> : null}
          <Field label="Номер чипа" value={cardNo} onChangeText={setCardNo} autoCapitalize="characters" maxLength={32} placeholder="Например: 0012345678" />
          <Field label="Название" value={label} onChangeText={setLabel} maxLength={40} placeholder="Например: Брелок на ключах" />
          <Button variant="fill" title="Добавить чип" loading={busy === 'add'} onPress={addCard} />
        </Box>
      ) : null}

      <SectionTitle>Код на домофоне</SectionTitle>
      <Box>
        <Body muted style={{ fontSize: 13, marginBottom: 12 }}>{keys.hasPin ? 'Код задан. Введите новый, чтобы сменить.' : 'Наберите код на домофоне, чтобы открыть дверь без ключа.'}</Body>
        <Field label="Новый код (4–8 цифр)" value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={8} />
        <Field label="Повторите код" value={pin2} onChangeText={(v) => setPin2(v.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={8} />
        <Button variant="fill" title="Сохранить код" loading={busy === 'pin'} onPress={async () => {
          if (!/^\d{4,8}$/.test(pin)) return setError('Код — от 4 до 8 цифр');
          if (weakPin(pin)) return setError('Слишком простой код — его легко угадать');
          if (pin !== pin2) return setError('Коды не совпадают');
          if (await run('pin', () => api.setPin(pin), 'ok')) { setPin(''); setPin2(''); }
        }} />
      </Box>
      {keys.validTo && !keys.validTo.startsWith('2037')
        ? <Body muted style={{ fontSize: 13, marginTop: 14, textAlign: 'center' }}>{`Доступ до ${new Date(keys.validTo).toLocaleDateString('ru-RU')}`}</Body> : null}
    </Screen>
  );
}
