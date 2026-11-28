// Рисование значка «Домофон» в PNG без сторонних библиотек.
// Используется для значков веб-приложения (tools/make-icons.js) и Android/iOS (mobile/scripts/native-icons.js).
const zlib = require('zlib');

const TOP = [10, 132, 255], BOTTOM = [0, 88, 208]; // градиент фона значка

// фигуры в единичных координатах (0..1): SDF — расстояние до края, отрицательное внутри
function roundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
const circle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;
function capsule(x, y, ax, ay, bx, by, r) {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}
// домофон: корпус-контур, камера, две строки динамика
function glyph(x, y) {
  const stroke = 0.034;
  const body = Math.abs(roundRect(x, y, 0.5, 0.5, 0.17, 0.27, 0.07)) - stroke;
  const cam = circle(x, y, 0.5, 0.355, 0.052);
  const l1 = capsule(x, y, 0.43, 0.56, 0.57, 0.56, stroke);
  const l2 = capsule(x, y, 0.43, 0.65, 0.57, 0.65, stroke);
  return Math.min(body, cam, l1, l2) < 0;
}

/**
 * Рисует PNG.
 * width/height — размер картинки; icon — размер значка в пикселях (по центру), по умолчанию на всю картинку;
 * shape — 'square' | 'rounded' | 'circle' | 'none' (без фона: только белый рисунок — передний план адаптивного значка Android);
 * glyphScale — масштаб рисунка внутри значка; background — [r,g,b] вокруг значка или null (прозрачно);
 * alpha — false для PNG без прозрачности (App Store требует так для значка 1024×1024).
 */
function renderPng({ width, height = width, icon = Math.min(width, height), shape = 'square', glyphScale = 1,
  background = null, alpha = true, ss = 4 }) {
  const ch = alpha ? 4 : 3, stride = width * ch + 1, raw = Buffer.alloc(stride * height);
  const x0 = (width - icon) / 2, y0 = (height - icon) / 2;
  const bg = background ? [...background, 255] : [255, 255, 255, 0];
  for (let py = 0; py < height; py++) {
    raw[py * stride] = 0; // фильтр строки PNG: нет
    for (let px = 0; px < width; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (px + (sx + 0.5) / ss - x0) / icon, v = (py + (sy + 0.5) / ss - y0) / icon;
          let c = bg;
          const inIcon = u >= 0 && u <= 1 && v >= 0 && v <= 1 && (
            shape === 'square' || shape === 'none' ||
            (shape === 'circle' && circle(u, v, 0.5, 0.5, 0.5) < 0) ||
            (shape === 'rounded' && roundRect(u, v, 0.5, 0.5, 0.5, 0.5, 0.225) < 0));
          if (inIcon) {
            if (glyph(0.5 + (u - 0.5) / glyphScale, 0.5 + (v - 0.5) / glyphScale)) c = [255, 255, 255, 255];
            else if (shape !== 'none') c = [...TOP.map((t, i) => t + (BOTTOM[i] - t) * v), 255];
          }
          // смешиваем с учётом прозрачности, чтобы края были гладкими
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const o = py * stride + 1 + px * ch, n = ss * ss;
      const k = a ? 1 / a : 0;
      if (alpha) {
        raw[o] = Math.round(r * k); raw[o + 1] = Math.round(g * k); raw[o + 2] = Math.round(b * k); raw[o + 3] = Math.round(a / n);
      } else { // без прозрачности: подкладываем белый
        const al = a / n / 255;
        raw[o] = Math.round(r * k * al + 255 * (1 - al)); raw[o + 1] = Math.round(g * k * al + 255 * (1 - al)); raw[o + 2] = Math.round(b * k * al + 255 * (1 - al));
      }
    }
  }
  return encodePng(width, height, raw, alpha);
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const x of buf) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(width, height, raw, alpha) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2; // 8 бит, RGBA или RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
// размер существующего PNG — чтобы заменить картинку шаблона такой же по размеру
function pngSize(buf) { return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }; }

module.exports = { renderPng, pngSize };
