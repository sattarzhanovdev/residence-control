# Развёртывание

## Как устроено сейчас

```
 Жители (интернет)                                                   Вы (Tailscale)
        │ https://104-248-147-179.sslip.io                                  │
        ▼                                                                   ▼
 ┌─────────────────────────────────────────────────────────────┐   https://domofon-vps.tail9c75c3.ts.net:8443
 │ VPS 104.248.147.179 (Ubuntu, Docker, /opt/domofon)           │◀──────────┘
 │  caddy   :443 ─────────▶ panel :8090  приложение жителей     │
 │                          panel :3000  админ-панель (Tailscale)│
 │  go2rtc  :8555 видео для телефонов, API 127.0.0.1:1984       │
 │  data/   devices.json, config.json, residence.db, push.json  │
 │  intercom-tunnel (sshuttle) ── 192.168.1.192/27 ──┐          │
 └───────────────────────────────────────────────────┼──────────┘
                                                     │ SSH через Tailscale
                                     ┌───────────────▼──────────────┐
                                     │ мини-ПК amanatresidence (ЖК) │  ← только ключ VPS в ~/.ssh
                                     └───────────────┬──────────────┘
                                                     ▼
                                       Домофоны 192.168.1.201–216
```

- **Всё работает на VPS**: панель, реестр жителей и счета (SQLite), API приложения, видео, push, HTTPS.
- **Мини-ПК** только пропускает VPS к домофонам (SSH-туннель sshuttle). Мини-ПК в чужом аккаунте Tailscale,
  поэтому маршруты Tailscale через него не работают — туннель решает это без изменений на мини-ПК.
- **Наружу** через Caddy выставлен только порт 8090: API жителей, страницы оплаты, веб-приложение `/app`,
  политика конфиденциальности. Админка — только через Tailscale (`tailscale serve`).

Установка с нуля и обслуживание — [deploy/vps/README.md](../deploy/vps/README.md).

## Обновление кода на VPS
```powershell
scp -r server.js lib public deploy root@104.248.147.179:/opt/domofon/
```
```bash
cd /opt/domofon/deploy/vps && sudo docker compose up -d --build panel
```

## Настройки панели (переменные окружения, deploy/vps/docker-compose.yml)
| Переменная | Значение на VPS | Зачем |
|---|---|---|
| `PORT` / `APP_PORT` | 3000 / 8090 | админка / приложение жителей |
| `BIND_HOST` | 127.0.0.1 | слушать только локально |
| `PUBLIC_URL` | https://<домен> | адрес для жителей и возврата после оплаты |
| `TRUST_PROXY` | 1 | реальный адрес клиента из Caddy (защита от подбора) |
| `GO2RTC_URL`, `GO2RTC_CONFIG` | http://127.0.0.1:1984, /video/go2rtc.yaml | видео |
| `GO2RTC_WEBRTC`, `GO2RTC_WEBRTC_LISTEN` | stun:8555, :8555 | видео телефонам через публичный IP |
| `MBANK_API_URL`, `MBANK_MERCHANT_ID`, `MBANK_SECRET` | — | оплата МБанком, см. [MBANK.md](MBANK.md) |

## Свой домен
1. A-запись домена (например `app.amanat-residence.kg`) → `104.248.147.179`.
2. На VPS: в `/opt/domofon/deploy/vps/.env` поменять `DOMAIN=…`, затем `docker compose up -d`.
3. В `mobile/app.json` → `extra.apiUrl` указать новый адрес и выпустить обновление приложения.

## Резервные копии
`/opt/domofon/deploy/vps/data` (жители, счета, пароли домофонов, ключи) и `video/`. Копируйте их регулярно
в надёжное место: без `residence.db` пропадут реестр жителей и счета.
