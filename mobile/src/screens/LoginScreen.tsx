import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { api, tokenStore } from '../api';
import { useApp } from '../state';
import { colors, fonts } from '../theme';
import { Body, Button, ErrorText, Field, FieldHandle, Icon, Screen } from '../ui';

// Вход: телефон + код от управляющей компании (или свой пароль)
export default function LoginScreen() {
  const { signIn } = useApp();
  const [phone, setPhone] = useState('+996 ');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const codeRef = useRef<FieldHandle>(null);

  async function submit() {
    setError(null);
    if (phone.replace(/\D/g, '').length < 9) return setError('Введите номер телефона');
    if (!code.trim()) return setError('Введите код или пароль');
    setLoading(true);
    try {
      const r = await api.login(phone, code.trim());
      await tokenStore.set(r.token);
      signIn(r.resident);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.parchment }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen>
        <View style={{ paddingTop: 40, paddingBottom: 32 }}>
          <View style={{ width: 64, height: 64, borderRadius: 20, backgroundColor: colors.dusk, alignItems: 'center', justifyContent: 'center', marginBottom: 24 }}>
            <Icon name="home" size={30} color="#fff" />
          </View>
          <Text style={{ fontFamily: fonts.sansSemi, fontSize: 13, letterSpacing: 0.8, textTransform: 'uppercase', color: colors.ash, marginBottom: 8 }}>Amanat Residence</Text>
          <Text style={{ fontFamily: fonts.serif, fontSize: 40, lineHeight: 46, color: colors.graphite, letterSpacing: -0.8 }}>Добро пожаловать домой</Text>
          <Body muted style={{ marginTop: 12 }}>Открывайте подъезд и калитки с телефона и оплачивайте счета — всё в одном приложении.</Body>
        </View>

        <Field label="Номер телефона" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel"
          textContentType="telephoneNumber" returnKeyType="next" onSubmitEditing={() => codeRef.current?.focus()} />
        <Field inputRef={codeRef} label="Код из управляющей компании или пароль" value={code} onChangeText={setCode}
          secureTextEntry placeholder="••••••" returnKeyType="go" onSubmitEditing={submit} />
        <ErrorText>{error}</ErrorText>
        <Button title="Войти" variant="fill" big icon="arrow-forward" onPress={submit} loading={loading} />

        <View style={{ flexDirection: 'row', gap: 10, marginTop: 24, padding: 14, borderRadius: 14, backgroundColor: colors.linen, borderWidth: 1, borderColor: colors.mist }}>
          <Icon name="information-circle-outline" size={20} color={colors.ash} />
          <Body muted style={{ flex: 1, fontSize: 13, lineHeight: 18 }}>Нет кода? Обратитесь в управляющую компанию — вам выдадут код для первого входа.</Body>
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}
