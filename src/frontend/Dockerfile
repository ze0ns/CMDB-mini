# --- сборка SPA ---
FROM node:20-alpine AS build
WORKDIR /build
COPY package.json ./
RUN npm install
COPY index.html vite.config.js ./
COPY src ./src
RUN npm run build

# --- раздача статики + прокси /api на backend (внутренняя сеть compose) ---
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /build/dist /usr/share/nginx/html
EXPOSE 3000
