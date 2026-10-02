# syntax=docker/dockerfile:1
#
# Imagen de runtime para la SPA. Sirve el build ya generado en el host
# (apps/web/dist) con nginx.
#
# El build se hace en el host a proposito: el daemon de Docker de este equipo no
# alcanza registry.npmjs.org de forma fiable, y el dist compilado es portable.
# Flujo de despliegue:
#   npm run build            # vite build -> apps/web/dist
#   docker compose build valetparking
#   docker compose up -d valetparking && docker compose restart caddy

FROM nginx:1.27-alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
