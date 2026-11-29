// Типы маршрутов приложения
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { CallInfo, Door, Invoice } from './api';

export type RootStack = {
  Tabs: undefined;
  Door: { door: Door };
  Invoice: { invoice: Invoice };
  History: undefined;
  Password: undefined;
  Talk: { call: CallInfo };
};
export type Tabs = { Home: undefined; Doors: undefined; Bills: undefined; Profile: undefined };

export type StackProps<K extends keyof RootStack> = NativeStackScreenProps<RootStack, K>;

// Ссылка на навигацию — для экрана звонка, который показывается поверх всех экранов
import { createNavigationContainerRef } from '@react-navigation/native';
export const navRef = createNavigationContainerRef<RootStack>();
