// Круглая кнопка «Открыть дверь»: замок → загрузка → галочка, с вибрацией
import * as Haptics from 'expo-haptics';
import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { api } from '../api';
import { colors, fonts } from '../theme';
import { Icon } from '../ui';

type State = 'idle' | 'opening' | 'opened' | 'error';
const haptic = (fn: () => Promise<void>) => { if (Platform.OS !== 'web') fn().catch(() => {}); };

export function useOpenDoor(doorId: string) {
  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState<string | null>(null);
  async function open() {
    if (state === 'opening') return;
    haptic(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
    setState('opening'); setError(null);
    try {
      await api.open(doorId);
      haptic(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
      setState('opened');
      setTimeout(() => setState('idle'), 3000);
    } catch (e) {
      haptic(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
      setState('error'); setError((e as Error).message);
      setTimeout(() => setState('idle'), 3500);
    }
  }
  return { state, error, open };
}

export function OpenButton({ state, onPress, size = 56 }: { state: State; onPress: () => void; size?: number }) {
  const bg = state === 'opened' ? colors.cerulean : state === 'error' ? colors.danger : colors.dusk;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Открыть дверь"
      hitSlop={8}
      style={({ pressed }) => ({
        width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center',
        transform: [{ scale: pressed ? 0.94 : 1 }],
        shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3,
      })}
    >
      {state === 'opening' ? <ActivityIndicator color="#fff" />
        : <Icon name={state === 'opened' ? 'checkmark' : state === 'error' ? 'alert' : 'lock-open'} size={size * 0.42} color="#fff" />}
    </Pressable>
  );
}

// Большая кнопка для экрана двери
export function BigOpenButton({ state, onPress }: { state: State; onPress: () => void }) {
  const label = state === 'opening' ? 'Открываю…' : state === 'opened' ? 'Дверь открыта' : state === 'error' ? 'Не получилось' : 'Нажмите, чтобы открыть';
  return (
    <View style={{ alignItems: 'center', paddingVertical: 12 }}>
      <OpenButton state={state} onPress={onPress} size={96} />
      <Text style={{ fontFamily: fonts.sansMedium, fontSize: 15, color: state === 'opened' ? colors.cerulean : colors.charcoal, marginTop: 14 }}>{label}</Text>
    </View>
  );
}
