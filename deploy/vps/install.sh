#!/usr/bin/env bash
# Установка панели домофонов и приложения жителя на VPS (Ubuntu 22.04 / 24.04).
# Запуск из папки проекта на VPS:   sudo ./deploy/vps/install.sh domofon.вашдом.kz
# Перед запуском: домен (A-запись) должен указывать на IP этого VPS.
set -euo pipefail

DOMAIN="${1:-}"
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
[ -n "$DOMAIN" ] || { echo "Укажите домен: sudo $0 domofon.вашдом.kz"; exit 1; }
cd "$(dirname "$0")"

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }

step "1/6 Docker"
# на VPS с 1 ГБ памяти сборке нужен файл подкачки
if [ "$(awk '/MemTotal/ {print $2}' /proc/meminfo)" -lt 2000000 ] && ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
if ! command -v docker >/dev/null 2>&1; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2
  systemctl enable --now docker
fi
docker compose version >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y docker-compose-v2

step "2/6 Tailscale"
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi

step "3/6 Файрвол: наружу только SSH, HTTPS и видео"
apt-get install -y ufw >/dev/null
# не отрезать себе SSH, даже если он на нестандартном порту
for p in $(ss -Htlnp 2>/dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]}' | sort -u) 22; do ufw allow "$p/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null          # Let's Encrypt и переход на https
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null         # HTTP/3
ufw allow 8555/tcp >/dev/null        # видео WebRTC
ufw allow 8555/udp >/dev/null
ufw allow in on tailscale0 >/dev/null
ufw --force enable

step "4/6 Папки данных"
mkdir -p data video
# пока панель не записала свой конфиг, go2rtc не должен слушать API снаружи
[ -f video/go2rtc.yaml ] || echo '{"api":{"listen":"127.0.0.1:1984"},"rtsp":{"listen":"127.0.0.1:8554"}}' > video/go2rtc.yaml
chown -R 1000:1000 data video
chmod 700 data video
echo "DOMAIN=$DOMAIN" > .env

step "5/6 Запуск (панель, видео, HTTPS)"
docker compose up -d --build

step "6/6 Связь с мини-ПК (Tailscale) и админ-панель"
# --accept-routes: VPS видит сеть домофонов, которую объявляет мини-ПК
if tailscale status >/dev/null 2>&1; then
  tailscale set --accept-routes
else
  echo "Сейчас появится ссылка — откройте её и войдите в тот же Tailscale, где мини-ПК."
  tailscale up --accept-routes --hostname=domofon-vps
fi
# порт 8443: 443 на VPS занят Caddy. Tailscale сам выдаёт настоящий сертификат для *.ts.net
tailscale serve --bg --https=8443 3000 >/dev/null
ADMIN_URL="$(tailscale serve status 2>/dev/null | grep -o 'https://[^ ]*' | head -1 || true)"

cat <<EOF

Готово.
  Приложение жителя:  https://$DOMAIN/app/
  Админ-панель:       ${ADMIN_URL:-https://domofon-vps.<ваш-tailnet>.ts.net:8443} (только с устройств в Tailscale)

Дальше:
  1. На мини-ПК в ЖК объявите сеть домофонов (один раз):
       sudo tailscale set --advertise-routes=192.168.1.0/24     # подставьте свою подсеть
     и подтвердите маршрут: https://login.tailscale.com/admin/machines → мини-ПК → Edit route settings.
  2. Проверьте с VPS:  ping <IP домофона>
  3. Откройте админ-панель, задайте пароль, добавьте домофоны по их IP в сети ЖК.
  4. Если сертификат не выдан:  docker compose logs caddy   (обычно домен ещё не указывает на этот VPS)
EOF
