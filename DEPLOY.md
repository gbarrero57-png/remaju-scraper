# Despliegue del scraper (REMAJU)

El scraper es un proceso **siempre encendido** (Express + bot de Telegram con
polling) que además necesita **Chromium** y **disco persistente** para SQLite.
No sirve para serverless (Vercel/Netlify). Opciones válidas: Railway, Render,
o un VPS con Docker.

## 0. Antes de desplegar: rotar credenciales

El `Dockerfile` anterior exponía credenciales en un repo público. Antes de
usar el nuevo despliegue hay que **regenerar**:

| Credencial | Dónde rotarla |
|---|---|
| `SUPABASE_SERVICE_KEY` | Supabase → Project Settings → API → regenerar `service_role` |
| `ADMIN_TELEGRAM_TOKEN` | Telegram → @BotFather → `/revoke` y nuevo token |
| `PROXY_USERNAME` / `PROXY_PASSWORD` | Panel de IPRoyal → regenerar usuario/clave |

Nunca vuelvas a pegar estos valores en el repo. Se configuran en el panel del
proveedor (variables de entorno).

## 1. Railway (recomendado)

1. Crea cuenta en <https://railway.com> y conecta el repo de GitHub
   `gbarrero57-png/remaju-scraper`.
2. **New Project → Deploy from GitHub repo** → selecciona el repo. Railway
   detecta el `Dockerfile` y usa `railway.json`.
3. En el servicio → **Variables**: copia todas las claves de `.env.example`
   con sus valores reales (las de pago y Supabase incluidas).
4. En el servicio → **Volumes** → **Add Volume** con mount path `/app/data`.
   Esto conserva `remaju.db` entre reinicios.
5. En **Settings → Networking → Public Networking** genera el dominio.
6. Verifica `https://<dominio>/health` → debe devolver `{"status":"ok",...}`.

## 2. Render

1. Crea cuenta en <https://render.com> y conecta el repo.
2. **New → Blueprint** → selecciona el repo. Render lee `render.yaml`
   (incluye el disco de 1 GB en `/app/data`).
3. Rellena las variables marcadas `sync: false`.
4. Al terminar, abre `https://<servicio>.onrender.com/health`.

> Nota: el plan `starter` es de pago. El plan free duerme el servicio y no
> permite discos persistentes, así que no es apto para el bot ni para SQLite.

## 3. VPS con Docker

En un VPS con Docker instalado:

```bash
git clone https://github.com/gbarrero57-png/remaju-scraper.git
cd remaju-scraper

# Crear .env con los valores reales (ver .env.example)
cp .env.example .env
# editar .env ...

docker build -t remaju-scraper .
docker run -d --name remaju-scraper --restart unless-stopped \
  --env-file .env \
  -p 3001:3001 \
  -v remaju-data:/app/data \
  remaju-scraper
```

Para exponerlo con HTTPS, ponerlo detrás de Caddy/Nginx/Traefik o EasyPanel.

## 4. Conectar el dashboard (Vercel)

Una vez tengas la URL pública del scraper:

1. Vercel → proyecto **remaju-dashboard** → Settings → Environment Variables.
2. Actualiza `SCRAPER_URL` con la URL nueva (sin barra final).
3. Redeploy del dashboard.
4. Prueba: inicia sesión y abre **Para ti** / **Explorar todo**.

## 5. Primer scrape

El scraper no scrapea solo al arrancar; el bot tiene los comandos para
dispararlo, o puedes hacerlo por HTTP:

```bash
curl -X POST https://<dominio>/scrape \
  -H "Content-Type: application/json" \
  -d '{"mode":"full"}'
```

Sigue el avance con `GET /results/<run_id>`.

## Variables de entorno

Ver `.env.example`. Las imprescindibles para que arranque:

- `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (bot)
- `ADMIN_TELEGRAM_TOKEN`, `ADMIN_TELEGRAM_CHAT_ID` (bot + alertas)
- `PROXY_SERVER`, `PROXY_USERNAME`, `PROXY_PASSWORD` (IPRoyal; sin proxy el
  scraping desde fuera de Perú puede fallar o ser bloqueado)
- `DB_PATH=/app/data/remaju.db` (ya viene en el Dockerfile)

## Nota sobre datos

La base SQLite del servidor anterior **se perdió** con el VPS. El nuevo
despliegue arranca vacío y se repuebla con el primer scrape `full`. Los
usuarios, filtros y suscripciones viven en Supabase, así que esos no se
pierden.
