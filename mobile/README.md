# Amanat Residence — приложение для жителей

React Native (Expo SDK 58), одна кодовая база для iPhone и Android.

## Что умеет

- **Вход** по номеру телефона и коду из управляющей компании (код выдаётся в админ-панели:
  «Жители» → житель → «Выдать код входа»). Потом житель может задать свой пароль.
- **Двери** — только свой подъезд и все калитки: открыть, посмотреть снимок камеры.
- **Счета** — сумма к оплате, оплата (сейчас демо, после подключения — МБанк), история.
- **Профиль** — данные, история открытий, смена пароля, выход.

## Запуск для разработки

```bash
npm install
EXPO_PUBLIC_API_URL=https://104-248-147-179.sslip.io npx expo start
```

Открыть на телефоне через приложение Expo Go (QR-код в терминале) или в браузере: `npx expo start --web`.
Без `EXPO_PUBLIC_API_URL` используется адрес из `app.json` → `extra.apiUrl`.

## Публикация в App Store и Google Play

1. Аккаунты разработчика: Apple Developer Program ($99/год) и Google Play Console ($25 один раз).
2. Указать боевой адрес API (VPS, `https://…`) в `app.json` → `extra.apiUrl`.
3. Сборка через EAS:
   ```bash
   npm install -g eas-cli
   eas login
   eas build:configure
   eas build --platform all
   eas submit --platform ios
   eas submit --platform android
   ```
4. Идентификаторы приложения: `kg.amanat.residence` (iOS и Android) — при необходимости поменять
   в `app.json` до первой публикации.
