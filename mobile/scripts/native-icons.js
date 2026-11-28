// Значки и заставки для Android и iOS вместо стандартных картинок Capacitor: npm run icons (из папки mobile)
const fs = require('fs');
const path = require('path');
const { renderPng, pngSize } = require('../../tools/icon-lib');

const ROOT = path.join(__dirname, '..');
const RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');
const IOS = path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets');
const SPLASH_BG = [242, 242, 247]; // как фон приложения
const write = (file, buf) => { fs.writeFileSync(file, buf); console.log('✓', path.relative(ROOT, file)); };

// --- Android: значки для каждой плотности экрана ---
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, k] of Object.entries(DENSITIES)) {
  const dir = path.join(RES, `mipmap-${d}`);
  if (!fs.existsSync(dir)) continue;
  const legacy = Math.round(48 * k), adaptive = Math.round(108 * k);
  write(path.join(dir, 'ic_launcher.png'), renderPng({ width: legacy, shape: 'rounded' }));
  write(path.join(dir, 'ic_launcher_round.png'), renderPng({ width: legacy, shape: 'circle' }));
  // адаптивный значок Android 8+: рисунок в безопасной зоне (66 из 108 dp), фон — цветом ниже
  write(path.join(dir, 'ic_launcher_foreground.png'), renderPng({ width: adaptive, shape: 'none', glyphScale: 0.75 }));
}
const bgXml = path.join(RES, 'values', 'ic_launcher_background.xml');
fs.writeFileSync(bgXml, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0570EC</color>\n</resources>\n');
console.log('✓', path.relative(ROOT, bgXml));

// --- Android: заставка при запуске (тех же размеров, что в шаблоне) ---
for (const dir of fs.readdirSync(RES).filter((d) => d.startsWith('drawable'))) {
  const file = path.join(RES, dir, 'splash.png');
  if (!fs.existsSync(file)) continue;
  const { width, height } = pngSize(fs.readFileSync(file));
  write(file, renderPng({ width, height, icon: Math.round(Math.min(width, height) * 0.24), shape: 'rounded', background: SPLASH_BG, ss: 3 }));
}

// --- iOS: значок 1024×1024 без прозрачности (требование App Store) и заставка ---
if (fs.existsSync(IOS)) {
  write(path.join(IOS, 'AppIcon.appiconset', 'AppIcon-512@2x.png'), renderPng({ width: 1024, alpha: false, ss: 3 }));
  const splashDir = path.join(IOS, 'Splash.imageset');
  const splash = renderPng({ width: 2732, icon: 400, shape: 'rounded', background: SPLASH_BG, ss: 2 });
  for (const f of fs.readdirSync(splashDir).filter((n) => n.endsWith('.png'))) write(path.join(splashDir, f), splash);
}
