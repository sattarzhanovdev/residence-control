// Собирает веб-часть мобильного приложения: копирует приложение жителя (public/app) в mobile/www
// и прописывает адрес сервера из mobile/app.config.json. Запуск: npm run build (из папки mobile).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, '..', 'public', 'app');
const OUT = path.join(ROOT, 'www');
const { server } = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.config.json'), 'utf8'));

let url;
try { url = new URL(server); } catch { throw new Error(`app.config.json: «${server}» — не адрес. Пример: https://domofon.example.kz`); }
if (url.protocol !== 'https:') throw new Error('app.config.json: адрес сервера должен начинаться с https:// — иначе App Store и Google Play не пропустят приложение');
if (url.hostname.endsWith('example.kz')) console.warn('⚠  В mobile/app.config.json ещё стоит пример адреса — впишите адрес своего сервера перед публикацией.');

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(SRC, OUT, { recursive: true, filter: (p) => !/[\\/]sw\.js$/.test(p) }); // service worker в приложении не нужен
fs.writeFileSync(path.join(OUT, 'config.js'),
  `// Создано mobile/scripts/build-www.js — не редактируйте вручную\nwindow.APP_CONFIG = ${JSON.stringify({ apiBase: url.origin })};\n`);
console.log(`✓ www собран, сервер: ${url.origin}`);
