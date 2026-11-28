// Настройки приложения жителя. В браузере сервер тот же, что отдал страницу, поэтому apiBase пустой.
// В мобильном приложении (Android/iOS) этот файл заменяется при сборке: mobile/scripts/build-www.js
// подставляет адрес сервера из mobile/app.config.json.
window.APP_CONFIG = window.APP_CONFIG || { apiBase: '' };
