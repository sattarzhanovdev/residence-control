// Карточка домофона на главном экране: последний снимок с камеры, название и кнопка «Открыть»
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native';
import { api, Door } from '../api';
import { colors, fonts, radius, shadow } from '../theme';
import { Icon } from '../ui';
import { doorIcon, doorSubtitle } from './DoorRow';
import { OpenButton, useOpenDoor } from './OpenButton';

const hhmm = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

// reloadKey — меняется при «потянуть, чтобы обновить» на главном: снимки грузятся заново
export function DoorCard({ door, onPress, reloadKey }: { door: Door; onPress: () => void; reloadKey: number }) {
  const { state, error, open } = useOpenDoor(door.id);
  const [shot, setShot] = useState<string | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setShot(await api.snapshot(door.id)); setAt(new Date()); setFailed(false); } catch { setFailed(true); }
    setLoading(false);
  }, [door.id]);
  useEffect(() => { load(); }, [load, reloadKey]);

  return (
    <View style={{ backgroundColor: colors.paper, borderRadius: radius.large, borderWidth: 1, borderColor: colors.mist, overflow: 'hidden', ...shadow }}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${door.name}: камера`}>
        <View style={{ aspectRatio: 16 / 9, backgroundColor: colors.dusk }}>
          {shot ? <Image source={{ uri: shot }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
          {!shot ? (
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              {loading ? <ActivityIndicator color="#fff" /> : <Icon name="videocam-off-outline" size={26} color="#9aa3b2" />}
              {failed && !loading ? <Text style={{ color: '#c9ced6', fontFamily: fonts.sans, fontSize: 13 }}>Камера недоступна</Text> : null}
            </View>
          ) : null}
          {at ? (
            <View style={{ position: 'absolute', left: 10, top: 10, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: 'rgba(31,31,41,0.6)' }}>
              <Icon name="camera-outline" size={13} color="#fff" />
              <Text style={{ color: '#fff', fontFamily: fonts.sansMedium, fontSize: 12 }}>{hhmm(at)}</Text>
            </View>
          ) : null}
          {loading && shot ? <ActivityIndicator color="#fff" style={{ position: 'absolute', right: 12, top: 12 }} /> : null}
        </View>
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 }}>
        <Icon name={doorIcon(door)} size={22} color={colors.twilight} />
        <Pressable style={{ flex: 1 }} onPress={onPress}>
          <Text style={{ fontFamily: fonts.sansSemi, fontSize: 16, color: colors.graphite }} numberOfLines={1}>{door.name}</Text>
          <Text style={{ fontFamily: fonts.sans, fontSize: 13, color: error ? colors.danger : state === 'opened' ? colors.cerulean : colors.ash, marginTop: 2 }} numberOfLines={1}>
            {error || (state === 'opened' ? 'Открыто' : doorSubtitle(door))}
          </Text>
        </Pressable>
        <OpenButton state={state} onPress={open} size={48} />
      </View>
    </View>
  );
}
