# Amanat Residence: панель домофонов, реестр жителей, счета и API приложения. Зависимостей нет — только Node.js
# (встроенная SQLite node:sqlite).
FROM node:24-alpine
WORKDIR /srv
# ffmpeg — звук с микрофона домофона в тестовый звонок
RUN apk add --no-cache ffmpeg
COPY server.js ./
COPY lib ./lib
COPY public ./public
# файлы, скопированные с Windows, бывают доступны только root — открываем на чтение всем
RUN chmod -R a+rX /srv
ENV NODE_ENV=production NODE_NO_WARNINGS=1
# не root: данные в /data принадлежат пользователю node (uid 1000)
USER node
CMD ["node", "server.js"]
