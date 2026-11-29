import { Fraunces_400Regular, Fraunces_500Medium } from '@expo-google-fonts/fraunces';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { Ionicons } from '@expo/vector-icons';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { IncomingCall } from './src/components/IncomingCall';
import { navRef, type RootStack, type Tabs } from './src/nav';
import BillsScreen from './src/screens/BillsScreen';
import DoorScreen from './src/screens/DoorScreen';
import DoorsScreen from './src/screens/DoorsScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import HomeScreen from './src/screens/HomeScreen';
import InvoiceScreen from './src/screens/InvoiceScreen';
import LoginScreen from './src/screens/LoginScreen';
import PasswordScreen from './src/screens/PasswordScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import TalkScreen from './src/screens/TalkScreen';
import { AppProvider, useApp } from './src/state';
import { colors, fonts } from './src/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

const Stack = createNativeStackNavigator<RootStack>();
const Tab = createBottomTabNavigator<Tabs>();

const navTheme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: colors.parchment, card: colors.paper, text: colors.graphite, border: colors.mist, primary: colors.dusk },
};

const TAB_ICONS: Record<keyof Tabs, [keyof typeof Ionicons.glyphMap, keyof typeof Ionicons.glyphMap]> = {
  Home: ['home', 'home-outline'],
  Doors: ['key', 'key-outline'],
  Bills: ['wallet', 'wallet-outline'],
  Profile: ['person-circle', 'person-circle-outline'],
};

function TabsScreen() {
  const { due } = useApp();
  // нижний бар под любой телефон: высота с учётом полоски жестов, на широких экранах подпись рядом с иконкой
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const wide = width >= 600;
  const bottom = Math.max(insets.bottom, 8);
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.dusk,
        tabBarInactiveTintColor: colors.ash,
        tabBarLabelPosition: wide ? 'beside-icon' : 'below-icon',
        tabBarStyle: { backgroundColor: colors.paper, borderTopColor: colors.mist, height: (wide ? 52 : 56) + bottom, paddingTop: 6, paddingBottom: bottom },
        tabBarItemStyle: { maxWidth: wide ? 200 : undefined },
        tabBarLabelStyle: { fontFamily: fonts.sansMedium, fontSize: wide ? 13 : 11 },
        tabBarIcon: ({ focused, color }) => <Ionicons name={TAB_ICONS[route.name][focused ? 0 : 1]} size={wide ? 22 : 24} color={color} />,
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ title: 'Главная' }} />
      <Tab.Screen name="Doors" component={DoorsScreen} options={{ title: 'Двери' }} />
      <Tab.Screen name="Bills" component={BillsScreen}
        options={{ title: 'Счета', tabBarBadge: due.count || undefined, tabBarBadgeStyle: { backgroundColor: colors.danger, fontFamily: fonts.sansSemi, fontSize: 11 } }} />
      <Tab.Screen name="Profile" component={ProfileScreen} options={{ title: 'Профиль' }} />
    </Tab.Navigator>
  );
}

function Root() {
  const { resident, ready } = useApp();
  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.parchment }} />;
  if (!resident) return <LoginScreen />;
  return (
    <Stack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: colors.parchment },
        headerShadowVisible: false,
        headerTintColor: colors.dusk,
        headerTitleStyle: { fontFamily: fonts.sansSemi, fontSize: 17, color: colors.graphite },
        headerBackTitle: 'Назад',
        contentStyle: { backgroundColor: colors.parchment },
      }}
    >
      <Stack.Screen name="Tabs" component={TabsScreen} options={{ headerShown: false }} />
      <Stack.Screen name="Door" component={DoorScreen} options={({ route }) => ({ title: route.params.door.name })} />
      <Stack.Screen name="Invoice" component={InvoiceScreen} options={{ title: 'Счёт' }} />
      <Stack.Screen name="History" component={HistoryScreen} options={{ title: 'История открытий' }} />
      <Stack.Screen name="Password" component={PasswordScreen} options={{ title: 'Сменить пароль' }} />
      <Stack.Screen name="Talk" component={TalkScreen} options={{ headerShown: false, presentation: 'fullScreenModal', gestureEnabled: false }} />
    </Stack.Navigator>
  );
}

export default function App() {
  const [loaded] = useFonts({ Fraunces_400Regular, Fraunces_500Medium, Inter_400Regular, Inter_500Medium, Inter_600SemiBold, ...Ionicons.font });
  useEffect(() => { if (loaded) SplashScreen.hideAsync().catch(() => {}); }, [loaded]);
  if (!loaded) return null;
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <AppProvider>
        <NavigationContainer theme={navTheme} ref={navRef}>
          <Root />
        </NavigationContainer>
        <IncomingCall />
      </AppProvider>
    </SafeAreaProvider>
  );
}
