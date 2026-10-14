# --- сборка SPA ---
# glibc-база: на alpine (musl) npm ci не ставит @rollup/rollup-linux-x64-musl
# из-за бага npm#4828 — сборка падала на rollup (Блок 4 аудита, п. 4.2).
FROM node:20-bookworm-slim AS build
WORKDIR /build
COPY package.json package-lock.json ./
# Блок 4 аудита: npm ci — детерминированная установка по lock-файлу
RUN npm ci
COPY index.html vite.config.js ./
# R3-6: public/ — favicon и прочая статика вне src/
COPY public ./public
COPY src ./src
RUN npm run build

# --- раздача статики + прокси /api на backend (внутренняя сеть compose) ---
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /build/dist /usr/share/nginx/html
EXPOSE 3000
