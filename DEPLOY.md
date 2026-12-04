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

## 1. Oracle Cloud Always Free (opción gratuita)

Es la única opción realmente gratuita para un proceso siempre encendido con
Chromium + SQLite: **2 vCPU / 12 GB RAM / 200 GB** (ARM Ampere A1), sin caducidad.
La tarjeta solo se usa para verificar identidad; no se cobra mientras te quedes
en el Always Free.

> La capacidad ARM gratis a veces aparece como *"out of host capacity"*. Si
> pasa, prueba otro dominio de disponibilidad o reintenta más tarde. La cuenta
> queda atada a la región que elijas al registrarte.

1. Crea la cuenta en <https://oracle.com/cloud/free> y elige una región cercana
   (por ejemplo, São Paulo o Santiago).
2. **Compute → Instances → Create instance**:
   - Imagen: **Ubuntu 22.04** o **24.04**
   - Shape: **VM.Standard.A1.Flex** (2 OCPU, 12 GB) ← Always Free
   - En **Advanced options → Cloud-init**, pega el contenido de
     [`deploy/oracle-cloud-init.sh`](deploy/oracle-cloud-init.sh)
3. Crea la instancia y conéctate por SSH:
   ```bash
   ssh ubuntu@<IP_PUBLICA>
   ```
4. Edita las variables:
   ```bash
   nano /opt/remaju-scraper/.env
   # completa Supabase, Telegram, proxy y:
   # DOMAIN=<IP_PUBLICA>.sslip.io
   ```
5. Levanta el stack (scraper + Caddy con HTTPS automático):
   ```bash
   cd /opt/remaju-scraper
   docker compose up -d --build
   docker compose logs -f scraper
   ```
6. Abre los puertos **80 y 443** también en la consola de Oracle
   (**VCN → Security Lists → Default Security List → Add Ingress Rule**,
   origen `0.0.0.0/0`).
7. Verifica: `https://<DOMAIN>/health`.

> `.sslip.io` resuelve `<IP>.sslip.io` a esa IP y Caddy obtiene el certificado
> Let's Encrypt solo. Si tienes dominio propio, apunta un registro A a la IP.

## 2. Railway (de pago, el más simple)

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

## 3. Render

1. Crea cuenta en <https://render.com> y conecta el repo.
2. **New → Blueprint** → selecciona el repo. Render lee `render.yaml`
   (incluye el disco de 1 GB en `/app/data`).
3. Rellena las variables marcadas `sync: false`.
4. Al terminar, abre `https://<servicio>.onrender.com/health`.

> Nota: el plan `starter` es de pago. El plan free duerme el servicio y no
> permite discos persistentes, así que no es apto para el bot ni para SQLite.

## 4. VPS con Docker (incluye docker-compose + HTTPS)

En un VPS con Docker instalado, la forma más simple (incluye HTTPS con Caddy):

```bash
git clone https://github.com/gbarrero57-png/remaju-scraper.git
cd remaju-scraper

cp .env.example .env
# editar .env: secretos y DOMAIN=<IP>.sslip.io o tu dominio

docker compose up -d --build
docker compose logs -f scraper
```

Sin Caddy (solo el scraper, para ponerlo detrás de tu propio proxy):

```bash
docker build -t remaju-scraper .
docker run -d --name remaju-scraper --restart unless-stopped \
  --env-file .env \
  -p 3001:3001 \
  -v remaju-data:/app/data \
  remaju-scraper
```

Si usas Oracle Cloud, recuerda abrir **80/443** en la Security List del VCN
además del firewall del sistema.

## 5. Conectar el dashboard (Vercel)

Una vez tengas la URL pública del scraper:

1. Vercel → proyecto **remaju-dashboard** → Settings → Environment Variables.
2. Actualiza `SCRAPER_URL` con la URL nueva (sin barra final).
3. Redeploy del dashboard.
4. Prueba: inicia sesión y abre **Para ti** / **Explorar todo**.

## 6. Primer scrape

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
