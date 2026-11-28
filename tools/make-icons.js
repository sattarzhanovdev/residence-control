// Значки веб-приложения жителя: node tools/make-icons.js
// Фон на весь квадрат — iOS и Android сами скругляют углы («maskable»).
const fs = require('fs');
const path = require('path');
const { renderPng } = require('./icon-lib');

const OUT = path.join(__dirname, '..', 'public', 'app', 'icons');
fs.mkdirSync(OUT, { recursive: true });
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  fs.writeFileSync(path.join(OUT, name), renderPng({ width: size }));
  console.log('✓', name);
}
