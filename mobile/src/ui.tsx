// Общие элементы интерфейса Amanat Residence: экраны, заголовки, карточки, списки с иконками, кнопки
import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TextInputProps, View, ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts, radius, shadow } from './theme';

export type IconName = React.ComponentProps<typeof Ionicons>['name'];
export const Icon = ({ name, size = 22, color = colors.twilight }: { name: IconName; size?: number; color?: string }) =>
  <Ionicons name={name} size={size} color={color} />;

// Экран с прокруткой. top — отступ под системную строку (для экранов без шапки)
export function Screen({ children, onRefresh, refreshing = false, top = true }: {
  children: React.ReactNode; onRefresh?: () => void; refreshing?: boolean; top?: boolean;
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.parchment }}
      // экраны без нижней панели (top=false) — с отступом под полоску жестов iPhone
      contentContainerStyle={{ paddingTop: top ? insets.top + 12 : 16, paddingBottom: 32 + (top ? 0 : insets.bottom), paddingHorizontal: 16 }}
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.ash} /> : undefined}
      keyboardShouldPersistTaps="handled"
    >
      <View style={{ width: '100%', maxWidth: 560, alignSelf: 'center' }}>{children}</View>
    </ScrollView>
  );
}

export const Eyebrow = ({ children, style }: { children: React.ReactNode; style?: object }) => (
  <Text style={[s.eyebrow, style]}>{children}</Text>
);
export const Display = ({ children, style }: { children: React.ReactNode; style?: object }) => (
  <Text style={[s.display, style]}>{children}</Text>
);
export const Heading = ({ children, style }: { children: React.ReactNode; style?: object }) => (
  <Text style={[s.heading, style]}>{children}</Text>
);
export const Body = ({ children, muted, style }: { children: React.ReactNode; muted?: boolean; style?: object }) => (
  <Text style={[s.body, muted && { color: colors.ash }, style]}>{children}</Text>
);
export const SectionTitle = ({ children, action, onAction }: { children: string; action?: string; onAction?: () => void }) => (
  <View style={s.sectionRow}>
    <Text style={s.section}>{children}</Text>
    {action ? <Pressable onPress={onAction} hitSlop={10}><Text style={s.sectionAction}>{action}</Text></Pressable> : null}
  </View>
);

export const Card = ({ children, style }: { children: React.ReactNode; style?: ViewStyle | ViewStyle[] }) => (
  <View style={[s.card, style]}>{children}</View>
);

// Иконка в круге — как в настройках телефона
export const IconCircle = ({ name, bg = colors.linen, color = colors.twilight, size = 40 }: {
  name: IconName; bg?: string; color?: string; size?: number;
}) => (
  <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', borderWidth: bg === colors.linen ? 1 : 0, borderColor: colors.mist }}>
    <Icon name={name} size={size * 0.5} color={color} />
  </View>
);

// Сгруппированный список (как «Настройки» в iPhone)
export const ListGroup = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[s.group, style]}>
      {items.map((c, i) => (
        <View key={i}>
          {i > 0 ? <View style={s.sep} /> : null}
          {c}
        </View>
      ))}
    </View>
  );
};
export function ListRow({ icon, iconColor, title, subtitle, value, onPress, danger, chevron = !!onPress, right }: {
  icon?: IconName; iconColor?: string; title: string; subtitle?: string; value?: string; onPress?: () => void;
  danger?: boolean; chevron?: boolean; right?: React.ReactNode;
}) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [s.row, pressed && onPress && { backgroundColor: colors.linen }]}>
      {icon ? <Icon name={icon} size={22} color={danger ? colors.danger : iconColor || colors.twilight} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={[s.rowTitle, danger && { color: colors.danger }]} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={s.rowSub} numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      {value ? <Text style={s.rowValue}>{value}</Text> : null}
      {right}
      {chevron ? <Icon name="chevron-forward" size={18} color={colors.fog} /> : null}
    </Pressable>
  );
}

type BtnVariant = 'primary' | 'secondary' | 'fill' | 'ghost' | 'danger';
export function Button({ title, onPress, variant = 'secondary', loading, disabled, style, big, icon }: {
  title: string; onPress?: () => void; variant?: BtnVariant; loading?: boolean; disabled?: boolean; style?: ViewStyle; big?: boolean; icon?: IconName;
}) {
  const v = btn[variant];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      style={({ pressed }) => [s.btn, big && s.btnBig, v.box, (disabled || loading) && { opacity: 0.5 }, pressed && { opacity: 0.8, transform: [{ scale: 0.99 }] }, style]}
    >
      {loading ? <ActivityIndicator color={v.text.color} /> : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {icon ? <Icon name={icon} size={big ? 20 : 18} color={v.text.color} /> : null}
          <Text style={[s.btnText, big && { fontSize: 17 }, v.text]}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

// Переключатель «К оплате / Оплаченные»
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { id: T; title: string }[]; onChange: (v: T) => void }) {
  return (
    <View style={s.seg}>
      {options.map((o) => (
        <Pressable key={o.id} onPress={() => onChange(o.id)} style={[s.segItem, value === o.id && s.segActive]}>
          <Text style={[s.segText, value === o.id && { color: colors.graphite, fontFamily: fonts.sansSemi }]}>{o.title}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export type FieldHandle = { focus: () => void } | null;
export function Field({ label, style, inputRef, ...p }: TextInputProps & { label: string; inputRef?: React.RefObject<FieldHandle> }) {
  return (
    <View style={{ marginBottom: 18 }}>
      <Text style={s.label}>{label}</Text>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <TextInput ref={inputRef as any} placeholderTextColor={colors.fog} style={[s.input, style]} {...p} />
    </View>
  );
}

export const Badge = ({ title, tone = 'neutral' }: { title: string; tone?: 'neutral' | 'ok' | 'bad' }) => (
  <View style={[s.badge, tone === 'ok' && { borderColor: colors.signal }, tone === 'bad' && { borderColor: colors.danger }]}>
    <Text style={[s.badgeText, tone === 'ok' && { color: colors.cerulean }, tone === 'bad' && { color: colors.danger }]}>{title}</Text>
  </View>
);

export const ErrorText = ({ children }: { children?: string | null }) =>
  children ? <Text style={s.error}>{children}</Text> : null;

export const Empty = ({ icon, title, text }: { icon: IconName; title: string; text?: string }) => (
  <View style={{ alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24 }}>
    <IconCircle name={icon} size={64} />
    <Text style={[s.heading, { marginTop: 16, textAlign: 'center' }]}>{title}</Text>
    {text ? <Text style={[s.body, { color: colors.ash, textAlign: 'center', marginTop: 6 }]}>{text}</Text> : null}
  </View>
);

const btn: Record<BtnVariant, { box: ViewStyle; text: { color: string } }> = {
  primary: { box: { borderColor: colors.signal, backgroundColor: 'transparent' }, text: { color: colors.signal } },
  secondary: { box: { borderColor: colors.twilight, backgroundColor: 'transparent' }, text: { color: colors.twilight } },
  fill: { box: { borderColor: colors.dusk, backgroundColor: colors.dusk }, text: { color: '#fff' } },
  ghost: { box: { borderColor: 'transparent', backgroundColor: 'transparent' }, text: { color: colors.charcoal } },
  danger: { box: { borderColor: colors.mist, backgroundColor: colors.paper }, text: { color: colors.danger } },
};

export const s = StyleSheet.create({
  eyebrow: { fontFamily: fonts.sansMedium, fontSize: 12, letterSpacing: 0.8, textTransform: 'uppercase', color: colors.ash, marginBottom: 6 },
  display: { fontFamily: fonts.serif, fontSize: 34, lineHeight: 40, letterSpacing: -0.7, color: colors.graphite },
  heading: { fontFamily: fonts.serif, fontSize: 22, lineHeight: 28, letterSpacing: -0.5, color: colors.graphite },
  body: { fontFamily: fonts.sans, fontSize: 15, lineHeight: 22, letterSpacing: -0.15, color: colors.charcoal },
  sectionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 24, marginBottom: 10, paddingHorizontal: 4 },
  section: { fontFamily: fonts.sansSemi, fontSize: 13, letterSpacing: 0.6, textTransform: 'uppercase', color: colors.ash },
  sectionAction: { fontFamily: fonts.sansMedium, fontSize: 14, color: colors.cerulean },
  card: { backgroundColor: colors.paper, borderColor: colors.mist, borderWidth: 1, borderRadius: radius.large, padding: 16, ...shadow },
  group: { backgroundColor: colors.paper, borderColor: colors.mist, borderWidth: 1, borderRadius: radius.large, overflow: 'hidden', ...shadow },
  sep: { height: 1, backgroundColor: colors.mist, marginLeft: 52 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 14, minHeight: 56 },
  rowTitle: { fontFamily: fonts.sansMedium, fontSize: 16, color: colors.graphite, letterSpacing: -0.16 },
  rowSub: { fontFamily: fonts.sans, fontSize: 13, color: colors.ash, marginTop: 2 },
  rowValue: { fontFamily: fonts.sans, fontSize: 15, color: colors.ash },
  btn: { borderWidth: 1, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
  btnBig: { paddingVertical: 16, minHeight: 56, borderRadius: 14 },
  btnText: { fontFamily: fonts.sansSemi, fontSize: 15, letterSpacing: -0.15 },
  seg: { flexDirection: 'row', backgroundColor: colors.linen, borderRadius: 12, padding: 4, borderWidth: 1, borderColor: colors.mist },
  segItem: { flex: 1, paddingVertical: 9, borderRadius: 9, alignItems: 'center' },
  segActive: { backgroundColor: colors.paper, ...shadow, shadowOpacity: 0.06 },
  segText: { fontFamily: fonts.sansMedium, fontSize: 14, color: colors.ash },
  label: { fontFamily: fonts.sans, fontSize: 13, color: colors.ash, marginBottom: 6 },
  input: {
    fontFamily: fonts.sans, fontSize: 17, color: colors.charcoal, backgroundColor: colors.linen,
    borderBottomWidth: 1, borderBottomColor: colors.charcoal, paddingHorizontal: 12, paddingVertical: 13, borderTopLeftRadius: 8, borderTopRightRadius: 8,
  },
  badge: { borderWidth: 1, borderColor: colors.mist, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start', backgroundColor: colors.paper },
  badgeText: { fontFamily: fonts.sansMedium, fontSize: 12, color: colors.ash },
  error: { fontFamily: fonts.sans, fontSize: 14, color: colors.danger, marginBottom: 12 },
});
