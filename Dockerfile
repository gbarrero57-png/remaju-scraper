FROM node:22-slim

# Dependencias del sistema para Playwright/Chromium + build de better-sqlite3
RUN apt-get update && apt-get install -y \
    chromium \
    libnss3 \
    libatk-bridge2.0-0 \
    libdrm2 \
    libxkbcommon0 \
    libgbm1 \
    libasound2 \
    ca-certificates \
    python3 \
    make \
    g++ \
    --no-install-recommends && \
    rm -rf /var/lib/apt/lists/*

# Config no sensible. Los secretos (Supabase, Telegram, proxy) se inyectan
# como variables de entorno del proveedor; NUNCA se ponen en este archivo.
ENV NODE_ENV=production \
    PORT=3001 \
    DB_PATH=/app/data/remaju.db \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app

# Directorio de datos: montar aquí un volumen persistente para conservar SQLite.
RUN mkdir -p /app/data

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

# Cambiar este valor fuerza un rebuild completo de la capa de código.
ARG CACHEBUST=8
COPY src/ ./src/

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3001/health', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

CMD ["node", "src/server.js"]
