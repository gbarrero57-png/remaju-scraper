# Despliegue en AWS (EC2 + Docker + Caddy)

Despliegue productivo actual del scraper. Reemplaza al VPS anterior.

## Recursos

| Recurso | Valor |
|---|---|
| Cuenta / perfil AWS | `265222804604` · perfil CLI `remaju` |
| Región | `us-east-2` (Ohio) — obligatoria en la nueva experiencia AWS |
| Instancia | `i-0244c90082144e5c4` · `t4g.small` (2 vCPU ARM, 2 GB) · Ubuntu 24.04 LTS ARM64 |
| Zona | `us-east-2a` · subred `subnet-0d33ee7bd8afad279` (VPC default `vpc-0820b641b181d7886`) |
| IP fija | Elastic IP `13.184.51.99` (`eipalloc-0916c6f4e935763fc`) |
| Dominio | `13.184.51.99.sslip.io` (HTTPS automático vía Let's Encrypt) |
| Disco | 16 GB gp3 cifrado, `DeleteOnTermination=false` |
| Security Group | `sg-0acf5ca3a530ef66b` — 80/443 abiertos; 22 solo IP del admin; 5432 abierto (Postgres TLS para Vercel) |
| Key pair | `remaju-scraper-key` (privada local en `~/.ssh/remaju-scraper`) |
| Swap | 2 GB (`/swapfile`) para Chromium |
| Directorio app | `/opt/remaju-scraper` (clone del repo + `.env` modo 600) |
| Volumen SQLite | Docker `remaju-scraper_remaju-data` → `/app/data` (remates scrapeados) |
| Volumen Postgres | Docker `remaju-scraper_remaju-pgdata` → `/var/lib/postgresql/data` (usuarios, filtros, push, tokens) |
| Postgres | `postgres:17-alpine` en el mismo compose, puerto `5432`, TLS con cert autofirmado |

Costo estimado: **≈ $17.2/mes** (instancia ~$12.26 + EBS ~$1.28 + IPv4 ~$3.65).
Los $100 de crédito del plan FREE alcanzan ~5.8 meses.

## Operación

```bash
# estado
ssh -i ~/.ssh/remaju-scraper ubuntu@13.184.51.99 'cd /opt/remaju-scraper && docker compose ps'

# logs
ssh -i ~/.ssh/remaju-scraper ubuntu@13.184.51.99 'cd /opt/remaju-scraper && docker compose logs -f --tail=100 scraper'

# actualizar código
ssh -i ~/.ssh/remaju-scraper ubuntu@13.184.51.99 \
  'cd /opt/remaju-scraper && git pull && docker compose up -d --build'

# reiniciar
ssh -i ~/.ssh/remaju-scraper ubuntu@13.184.51.99 'cd /opt/remaju-scraper && docker compose restart'

# salud
curl https://13.184.51.99.sslip.io/health
```

### Cron de scraping

`/usr/local/bin/remaju-scrape-cron.sh`, ejecutado por cron de root todos los días a las
11:17 UTC (06:17 America/Lima) con `POST /scrape {"mode":"delta"}`.
Log: `/var/log/remaju-scrape-cron.log`.

```bash
sudo crontab -e          # ajustar horario
sudo crontab -l          # ver actual
```

### Bloqueo de Radware (bot manager)

Si el portal responde `Radware Captcha Page` o redirige a `validate.perfdrive.com`,
el portal está en línea pero marcó la IP de salida (hoy `13.184.51.99`).

```bash
curl -s http://127.0.0.1:3001/diagnose   # "blocked": true, "title": "Radware Captcha Page"
```

La corrida falla en segundos con `[RADWARE_BLOCK]` (no espera el timeout del selector)
y el admin recibe un aviso específico con la IP de salida. Para bajar la huella:
`SCRAPER_MAX_PAGES` (default 120), `SCRAPER_PAGE_DELAY_MIN_MS` / `SCRAPER_PAGE_DELAY_MAX_MS`
(default 4000/7000). Si el bloqueo persiste, configurar `PROXY_*` (residencial) y
validar con `/proxy-test` antes de `/scrape`.

### Backup de Postgres (usuarios, filtros, suscripciones)

```bash
ssh -i ~/.ssh/remaju-scraper ubuntu@13.184.51.99 \
  'cd /opt/remaju-scraper && docker compose exec -T postgres \
     pg_dump -U remaju -d remaju --clean --if-exists' > remaju-postgres-$(date +%F).sql
```

Restaurar: `cat remaju-postgres-YYYY-MM-DD.sql | ssh ... 'docker compose exec -T postgres psql -U remaju -d remaju'`.

### Backup de SQLite (remates scrapeados)

```bash
ssh -i ~/.ssh/remaju-scraper ubuntu@13.184.51.99 \
  'cd /opt/remaju-scraper && docker compose exec -T scraper \
     node -e "const D=require(\"better-sqlite3\");const d=new D(process.env.DB_PATH);d.backup(\"/app/data/backup.db\").then(()=>console.log(\"ok\"))"'
# luego copiar con scp
```

## Variables de entorno

`.env` en el servidor (no se versiona). Obligatorias: `POSTGRES_PASSWORD`,
`DATABASE_URL` (rol `remaju_app`, host interno `postgres`), `AUTH_JWT_SECRET`,
`ADMIN_TELEGRAM_TOKEN`, `ADMIN_TELEGRAM_CHAT_ID`, `DOMAIN`.
`PROXY_*` es opcional: sin ellas el scraper sale directo (hoy Radware bloquea la IP de AWS).
`SCRAPER_MAX_PAGES=120` y `SCRAPER_PAGE_DELAY_MIN_MS` / `SCRAPER_PAGE_DELAY_MAX_MS`
(4000/7000) limitan el volumen y el ritmo del scraping.

### Variables en Vercel (dashboard)

Proyecto `remaju-dashboard` (team `redsolucionestis-projects`), entorno Production:

| Variable | Valor |
|---|---|
| `DATABASE_URL` | `postgres://remaju_app:<password>@13.184.51.99.sslip.io:5432/remaju?sslmode=require` |
| `PG_SSL_CA` | PEM del cert `secrets/server.crt` con saltos de línea escapados como `\n` (validación estricta) |
| `AUTH_JWT_SECRET` | HS256, mínimo 32 caracteres (el mismo del `.env` del servidor) |
| `SCRAPER_URL` | `https://13.184.51.99.sslip.io` |
| `VAPID_*`, `TELEGRAM_*`, `ADMIN_TELEGRAM_*`, `DISPATCH_SECRET` | ya existentes |

Notas:
- El código de `src/lib/db.ts` quita `sslmode` de la URL antes de pasarla a `pg` y decide el TLS él mismo
  (`PG_SSL_CA` → `rejectUnauthorized: true`; sin CA → `rejectUnauthorized: false`).
- El puerto 5432 está abierto en el Security Group porque Vercel usa IPs de salida dinámicas. La defensa es
  contraseña aleatoria + TLS + rol `remaju_app` sin DDL.
- Vercel bloquea deploys cuyo commit no tiene un autor vinculado a GitHub. Usar `Gabriel <gbarrero57@gmail.com>`.

## Pendiente / mantenimiento

- Rotar credenciales que estuvieron expuestas: token del bot de Telegram y
  credenciales de IPRoyal. El proyecto Supabase fue eliminado y ya no se usa.
- Al agotarse el crédito (o el 2027-06-04) migrar a Oracle Cloud Always Free
  usando `deploy/oracle-cloud-init.sh`, o pasar a plan pagado.
- La instancia tiene `DisableApiTermination=true`: hay que desactivarlo antes de
  terminar la instancia. El volumen EBS no se borra al terminar.
