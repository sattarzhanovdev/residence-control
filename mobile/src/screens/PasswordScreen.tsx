import React, { useState } from 'react';
import { api } from '../api';
import type { StackProps } from '../nav';
import { Body, Button, Card, ErrorText, Field, Screen } from '../ui';

export default function PasswordScreen({ navigation }: StackProps<'Password'>) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setMsg(null);
    if (next !== repeat) return setMsg('Новые пароли не совпадают');
    setBusy(true);
    try { await api.changePassword(cur, next); navigation.goBack(); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Screen top={false}>
      <Body muted style={{ marginBottom: 16 }}>Задайте свой пароль — дальше входите по телефону и паролю, без кода из управляющей компании.</Body>
      <Card>
        <Field label="Текущий код или пароль" value={cur} onChangeText={setCur} secureTextEntry />
        <Field label="Новый пароль (от 6 символов)" value={next} onChangeText={setNext} secureTextEntry />
        <Field label="Повторите новый пароль" value={repeat} onChangeText={setRepeat} secureTextEntry />
        <ErrorText>{msg}</ErrorText>
        <Button title="Сохранить пароль" variant="fill" big icon="checkmark" onPress={save} loading={busy} disabled={!cur || next.length < 6 || !repeat} />
      </Card>
    </Screen>
  );
}
