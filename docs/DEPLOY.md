# Развёртывание

## Как устроено

```
 Жители (интернет)                              Вы (Tailscale)
        │ https                                       │
        ▼                                             ▼
 ┌──────────────┐   Tailscale   ┌───────────────────────────────────────────┐
 │  VPS         │ ────────────► │ Сервер amanatresidence (в сети домофонов) │
 │  Caddy:443   │   :8090       │  intercom-panel  — панель :8080/:8443     │
 │  (HTTPS)     │               │                  — API жителей :8090      │
 └──────────────┘               │  intercom-video  — go2rtc (видео)         │
                                │  data/residence.db — жители, счета        │
                                └──────────────┬────────────────────────────┘
                                               │ ISAPI
                                               ▼
                                     Домофоны 192.168.1.201–216
```

- Админ-панель (`:8080`, `:8443`) доступна **только** через Tailscale.
- Наружу через VPS выставляется **только** порт `8090`: API приложения жителей и страницы оплаты.
  Маршрутов админки на нём нет.

## Сервер amanatresidence (уже работает)

```bash
docker run -d --name intercom-panel --restart unless-stopped --network host --user 1000:1000 \
  -e BIND_HOST=100.86.49.22 -e PORT=8080 -e HTTPS_PORT=8443 -e APP_PORT=8090 \
  -e DATA_DIR=/data -e TLS_DIR=/data/tls \
  -e GO2RTC_URL=http://127.0.0.1:1984 -e GO2RTC_CONFIG=/data/go2rtc.yaml \
  -e PUBLIC_URL=https://app.amanat-residence.kg \
  -v $HOME/intercom-panel:/app:ro -v $HOME/intercom-panel/data:/data \
  -w /app node:24-alpine node server.js
```

Для МБанка добавить `-e MBANK_API_URL=… -e MBANK_MERCHANT_ID=… -e MBANK_SECRET=…` (см. `docs/MBANK.md`).

## VPS (когда будет)

1. Любой VPS с Ubuntu, публичным IP и доменом (например `app.amanat-residence.kg` → IP VPS).
2. Поставить Tailscale и войти в **тот же** аккаунт, что и ваш компьютер — VPS увидит `100.86.49.22`.
3. Поставить Caddy (он сам получит HTTPS-сертификат) с конфигом `/etc/caddy/Caddyfile`:

   ```
   app.amanat-residence.kg {
       reverse_proxy 100.86.49.22:8090
   }
   ```

4. Указать этот адрес в `PUBLIC_URL` на сервере и в `mobile/app.json` → `extra.apiUrl`.
5. Проверить: `https://app.amanat-residence.kg/health` → `{"ok":true}`.
