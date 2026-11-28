// Типы маршрутов приложения
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { Door, Invoice } from './api';

export type RootStack = {
  Tabs: undefined;
  Door: { door: Door };
  Invoice: { invoice: Invoice };
  History: undefined;
  Password: undefined;
  Live: { door: Door; talk?: boolean };
  Call: { callId: string; doorName: string };
  Keys: undefined;
};
export type Tabs = { Home: undefined; Doors: undefined; Bills: undefined; Profile: undefined };

export type StackProps<K extends keyof RootStack> = NativeStackScreenProps<RootStack, K>;
