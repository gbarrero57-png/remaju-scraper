const { Pool } = require('pg')

let pool = null

function getPool () {
  if (pool) return pool

  const raw = process.env.DATABASE_URL
  if (!raw) throw new Error('DATABASE_URL no configurada')

  const url = new URL(raw)
  const sslMode = url.searchParams.get('sslmode') || ''
  url.searchParams.delete('sslmode')

  const ssl = sslMode
    ? (process.env.PG_SSL_CA
        ? { ca: process.env.PG_SSL_CA.replace(/\\n/g, '\n'), rejectUnauthorized: true }
        : { rejectUnauthorized: false })
    : undefined

  pool = new Pool({
    connectionString: url.toString(),
    ssl,
    max: Number(process.env.PG_POOL_MAX || 3),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  })
  pool.on('error', (err) => console.error('[db] error inesperado en el pool:', err.message))
  return pool
}

async function q (text, params = []) {
  const res = await getPool().query(text, params)
  return res.rows
}

async function q1 (text, params = []) {
  const rows = await q(text, params)
  return rows[0] || null
}

// Upsert parcial de remaju_filters: solo actualiza las columnas enviadas,
// para no pisar el resto de la configuración del usuario.
const FILTER_COLUMNS = ['min_price_usd', 'max_price_usd', 'property_types', 'tiers', 'districts']

async function upsertFiltros (userId, fields) {
  const keys = Object.keys(fields).filter((k) => FILTER_COLUMNS.includes(k))
  if (!keys.length) return null

  const cols = ['user_id', ...keys]
  const vals = [userId, ...keys.map((k) => fields[k])]
  const placeholders = cols.map((_, i) => `$${i + 1}`)
  const updates = keys.map((k) => `${k} = excluded.${k}`).join(', ')

  const rows = await q(
    `insert into remaju_filters (${cols.join(', ')})
     values (${placeholders.join(', ')})
     on conflict (user_id) do update set ${updates}, updated_at = now()
     returning *`,
    vals
  )
  return rows[0] || null
}

module.exports = { getPool, q, q1, upsertFiltros }
