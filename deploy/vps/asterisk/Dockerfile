# Asterisk — SIP-сервер для домофонов и приложения жителей (звонки вместо Unitify).
FROM ubuntu:24.04
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends asterisk asterisk-modules \
 && rm -rf /var/lib/apt/lists/*
# Asterisk работает под тем же uid 1000, что и панель: обе стороны читают generated/ без открытия прав всем
RUN userdel -r ubuntu 2>/dev/null; groupmod -g 1000 asterisk && usermod -u 1000 -g 1000 asterisk \
 && mkdir -p /etc/asterisk/generated /var/run/asterisk \
 && chown -R asterisk:asterisk /etc/asterisk /var/lib/asterisk /var/spool/asterisk /var/log/asterisk /var/run/asterisk /usr/share/asterisk
# свои настройки — поверх стандартных (остальные файлы пакета остаются)
COPY --chown=1000:1000 conf/ /etc/asterisk/
USER asterisk
CMD ["asterisk", "-f", "-vvv"]
