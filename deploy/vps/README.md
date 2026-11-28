# VPS для приложения жителей

```
 Телефоны жителей ──HTTPS──▶  VPS (домен, Caddy)                     ЖК
 (приложение, App Store,      ├─ панель + API жителя ──Tailscale──▶ мини-ПК ──▶ домофоны Hikvision
  Google Play)                ├─ go2rtc (видео) ◀──── RTSP ────────┘   (subnet router)
                              └─ админка: только внутри Tailscale
```

- **VPS делает всё:** панель, API приложения, видео, push-уведомления, HTTPS для домена.
- **Мини-ПК в ЖК** только пропускает VPS в сеть домофонов (одна настройка Tailscale). Старая панель на нём не трогается.
- **Из интернета открыто только приложение жителя** (`/app`, `/api/r`, `/privacy.html`). Админ-панель — только с ваших устройств в Tailscale.
- **Видео:** из ЖК на VPS идёт один поток с каждого домофона, сколько бы жителей ни смотрели; дальше VPS раздаёт его сам.

## Что понадобится
- **VPS** на Ubuntu 22.04/24.04: 1 vCPU, 1–2 ГБ памяти, публичный IPv4. Лучше ближе к ЖК (Казахстан — меньше задержка видео).
- **Домен**, например `domofon.вашдом.kz`: A-запись на IP VPS (сделать заранее — сертификат выдаётся по домену).
- Доступ к мини-ПК, чтобы один раз выполнить команду Tailscale (шаг 3).

## Установка

**1. Скопировать проект на VPS** (с вашего компьютера, из папки проекта):
```powershell
scp -r server.js lib public deploy root@IP_VPS:/opt/domofon/
```
(или `git clone` репозитория в `/opt/domofon`).

**2. Запустить установку на VPS:**
```bash
cd /opt/domofon
sudo bash deploy/vps/install.sh domofon.вашдом.kz
```
Скрипт поставит Docker и Tailscale (попросит войти в ваш Tailscale по ссылке), включит файрвол
(наружу только SSH, 80/443 и 8555 для видео), запустит панель, видео и HTTPS.

**3. На мини-ПК в ЖК — пустить VPS к домофонам** (один раз):
```bash
sudo tailscale set --advertise-routes=192.168.1.0/24
```
`192.168.1.0/24` замените на подсеть, где стоят домофоны. Затем https://login.tailscale.com/admin/machines →
мини-ПК → **Edit route settings** → включить маршрут. Если на мини-ПК не включена пересылка пакетов,
Tailscale подскажет команды (`net.ipv4.ip_forward=1`).

Проверка с VPS: `ping 192.168.1.201` (IP любого домофона).

**3а. Если мини-ПК в чужом аккаунте Tailscale** (расшарен вам) — маршруты через него не работают.
Тогда VPS ходит к домофонам по SSH-туннелю через мини-ПК (так настроено сейчас): на мини-ПК нужен только ключ VPS
в `~/.ssh/authorized_keys`, на VPS — служба `intercom-tunnel` (sshuttle):
```bash
apt-get install -y sshuttle
ssh-keygen -t ed25519 -N "" -f /root/.ssh/minipc        # ключ добавить на мини-ПК
# /etc/systemd/system/intercom-tunnel.service:
#   ExecStart=/usr/bin/sshuttle --method nat -r amanat@100.86.49.22 \
#     -e "ssh -i /root/.ssh/minipc -o IdentitiesOnly=yes -o BatchMode=yes -o ServerAliveInterval=15" 192.168.1.192/27
#   Restart=always
systemctl enable --now intercom-tunnel
```
Туннель пропускает только к адресам домофонов (192.168.1.192–223). Состояние: `systemctl status intercom-tunnel`.

**4. Админ-панель:** откройте адрес, который напечатал скрипт (`https://domofon-vps.<tailnet>.ts.net:8443`),
с компьютера или телефона в Tailscale. Задайте пароль, добавьте домофоны по их IP в сети ЖК.
Дальше всё как раньше: «Жители» → «Пригласить в приложение» — ссылки уже будут вести на `https://ваш-домен/app/`.

**5. Мобильное приложение:** в `mobile/app.config.json` впишите `"server": "https://domofon.вашдом.kz"`.

**6. Push-уведомления:** положите `push.json` и ключи Firebase/Apple в `/opt/domofon/deploy/vps/data/`
(как в [mobile/STORE.md](../../mobile/STORE.md), раздел 2) и выполните
`docker compose -f /opt/domofon/deploy/vps/docker-compose.yml restart panel`.

## Обновление
Скопировать новые `server.js`, `lib/` и `public/` в `/opt/domofon`, затем:
```bash
cd /opt/domofon/deploy/vps && sudo docker compose up -d --build
```

## Обслуживание
- Логи: `cd /opt/domofon/deploy/vps && sudo docker compose logs -f panel` (или `caddy`, `go2rtc`).
- Резервная копия: папки `deploy/vps/data` и `deploy/vps/video` — в них пароли домофонов, жители и ключи. Храните копию в надёжном месте.
- Сброс пароля админки: очистить `adminPassword` в `data/config.json`, `docker compose restart panel`.

## Важно
- Домофоны будут получать запросы от двух панелей — старой на мини-ПК и новой на VPS (плюс Unitify). Обе панели бережные
  (по одному запросу, кэш), но если старой панелью больше не пользуетесь — её лучше выключить.
- Если интернет в ЖК пропадёт, приложение покажет «Нет связи с домофоном»; домофоны, карты, коды и Face ID продолжат работать сами по себе.
