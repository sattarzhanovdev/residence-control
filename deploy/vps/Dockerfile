# Панель домофонов + API приложения жителя. Зависимостей нет — только Node.js.
FROM node:22-alpine
WORKDIR /srv
COPY server.js ./
COPY public ./public
# файлы, скопированные с Windows, бывают доступны только root — открываем на чтение всем
RUN chmod -R a+rX /srv
ENV NODE_ENV=production
# не root: данные в /data принадлежат пользователю node (uid 1000)
USER node
CMD ["node", "server.js"]
