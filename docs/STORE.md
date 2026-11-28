# Публикация Amanat Residence в App Store и Google Play

Приложение — `mobile/` (Expo, React Native), одна кодовая база на iPhone и Android.
Сборка идёт в облаке **EAS** — для iPhone не нужен Mac. Сервер для приложения уже работает на VPS.

## Что уже готово на сервере
- API приложения `/api/app` по HTTPS с настоящим сертификатом: вход, двери, снимки, счета и оплата, история,
  смена пароля; живое видео и разговор, звонки, Face ID, чипы, код, push-токены, **удаление аккаунта**.
- Политика конфиденциальности: `https://<адрес>/privacy.html`, удаление аккаунта: `https://<адрес>/privacy.html#delete`.
- Push «Звонят в домофон»: сервер отправляет сам (Android — Firebase, iPhone — Apple), нужен только `data/push.json`.

## Перед первой публикацией
1. **Адрес сервера** в `mobile/app.json` → `extra.apiUrl` (сейчас `https://104-248-147-179.sslip.io`;
   лучше свой домен — см. [DEPLOY.md](DEPLOY.md)).
2. **Политика конфиденциальности**: заполнить в `public/privacy.html` выделенное жёлтым (название УК, email).
3. **Идентификатор** `kg.amanat.residence` (в `app.json`) — после публикации поменять нельзя.
4. В приложении уже есть всё, что требуют магазины и жители: двери и камера, **живое видео и разговор**
   (страница `/app/live.html` внутри приложения), **экран звонка** и **push-уведомления**, **ключи** (Face ID,
   чипы, код), счета и оплата, история, смена пароля и **удаление аккаунта** в профиле.
   Push и видео проверяются только на телефоне (в веб-версии Expo их нет) — соберите тестовую версию:
   `eas build --profile preview --platform android` и установите APK на свой Android.

## Аккаунты
- Apple Developer Program — $99 в год, https://developer.apple.com/programs/
- Google Play Console — $25 один раз, https://play.google.com/console
  Новые **личные** аккаунты Google обязаны сначала провести закрытое тестирование: 12 тестировщиков 14 дней.
  У аккаунта организации (ОсОО/ИП) этого требования нет.

## Сборка и отправка (EAS)
```bash
cd mobile
npm install
npm install -g eas-cli
eas login
eas build:configure
eas build --platform all          # iPhone и Android в облаке
eas submit --platform ios         # в App Store Connect
eas submit --platform android     # в Google Play
```

## Push-уведомления
- **Android**: проект в Firebase → приложение Android `kg.amanat.residence` → `google-services.json` в `mobile/`
  (и `"googleServicesFile"` в `app.json`); «Сервисные аккаунты» → закрытый ключ → `data/firebase-service-account.json` на VPS.
- **iPhone**: developer.apple.com → Keys → ключ с *Apple Push Notifications service* → `AuthKey_XXXX.p8` в `data/` на VPS.
- `data/push.json` на VPS:
  ```json
  { "fcm":  { "serviceAccount": "firebase-service-account.json" },
    "apns": { "keyFile": "AuthKey_XXXX.p8", "keyId": "XXXX", "teamId": "YYYY", "bundleId": "kg.amanat.residence", "production": true } }
  ```
  затем `docker compose restart panel` — в логе появится «Push-уведомления: Android и iPhone».

## Анкеты магазинов
- **Данные (Google «Безопасность данных», Apple «App Privacy»)**: номер телефона, имя, фото (лицо для Face ID,
  по желанию), идентификаторы (push-токен), история проходов, платёжная информация (счета; оплата — на стороне банка).
  Цель — функциональность приложения; не для рекламы и не для отслеживания; шифруются при передаче; удаляются по запросу.
- **Доступ для проверяющих**: в админке создать тестового жителя, «Выдать код входа», задать пароль; в анкете —
  телефон и пароль и пояснение: «Приложение для жителей ЖК Amanat Residence. Аккаунты выдаёт управляющая компания.
  Удаление аккаунта: Профиль → Удалить аккаунт».
- **Apple**: приложение для закрытого круга жителей — чтобы не получить отказ «узкая аудитория», подайте заявку на
  **Unlisted App Distribution** (приложение ставится по прямой ссылке): https://developer.apple.com/support/unlisted-app-distribution/
- **Скриншоты**: iPhone 6,9" (1320×2868), Android — минимум 2 скриншота и баннер 1024×500.
