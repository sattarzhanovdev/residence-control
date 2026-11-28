// Строка двери: иконка подъезда/калитки, название, круглая кнопка открытия справа
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Door } from '../api';
import { colors, fonts } from '../theme';
import { IconCircle, IconName } from '../ui';
import { OpenButton, useOpenDoor } from './OpenButton';

export const doorIcon = (d: Door): IconName => (d.kind === 'gate' ? 'exit-outline' : 'business-outline');
export const doorSubtitle = (d: Door) => (d.kind === 'gate' ? 'Калитка · для всех жителей' : `Подъезд ${d.entrance}`);

export function DoorRow({ door, onPress }: { door: Door; onPress: () => void }) {
  const { state, error, open } = useOpenDoor(door.id);
  return (
    <Pressable onPress={onPress} style={({ pressed }) => ({
      flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingHorizontal: 14,
      backgroundColor: pressed ? colors.linen : colors.paper,
    })}>
      <IconCircle name={doorIcon(door)} size={44} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: fonts.sansSemi, fontSize: 16, color: colors.graphite }} numberOfLines={1}>{door.name}</Text>
        <Text style={{ fontFamily: fonts.sans, fontSize: 13, color: error ? colors.danger : state === 'opened' ? colors.cerulean : colors.ash, marginTop: 2 }} numberOfLines={1}>
          {error || (state === 'opened' ? 'Открыто' : doorSubtitle(door))}
        </Text>
      </View>
      <OpenButton state={state} onPress={open} />
    </Pressable>
  );
}
