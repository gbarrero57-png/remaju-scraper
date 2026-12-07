// Envío de alertas por Telegram desde el propio scraper.
//
// Antes esto vivía en el workflow n8n "REMAJU — Dispatch Diario". Como n8n
// ya no existe, el scraper hace el dispatch apenas termina una corrida
// exitosa: cruza los remates nuevos contra los filtros de cada usuario en
// Postgres, envía hasta MAX_ALERTS_PER_USER mensajes y registra cada envío
// en remaju_alert_log (la misma tabla que usa el dashboard para no repetir).
//
// También manda al admin un resumen de cada corrida (éxito o fallo), que es
// el "resultado del admin" pedido.

const logger = require('../utils/logger')
const { q } = require('../bot/db')

const BOT_TOKEN    = process.env.ADMIN_TELEGRAM_TOKEN
const ADMIN_CHAT   = process.env.ADMIN_TELEGRAM_CHAT_ID
const DASHBOARD    = (process.env.WEB_DASHBOARD_URL || '').replace(/\/+$/, '')
const MAX_PER_USER = Number(process.env.MAX_ALERTS_PER_USER || 8)
const SEND_DELAY   = 80 // ms entre mensajes, para no chocar con el rate limit

const TIER_LABEL = {
  super_ganga: '🔴 Super Ganga',
  muy_bueno:   '🟠 Muy Bueno',
  bueno:       '🟡 Bueno',
  aceptable:   '🟢 Aceptable',
}

const TYPE_LABEL = {
  casa:         '🏠 Casa',
  departamento: '🏢 Departamento',
  terreno:      '🌿 Terreno',
  local:        '🏪 Local',
  otro:         '🏗️ Otro',
}

const DEFAULT_FILTROS = {
  max_price_usd: 90000,
  property_types: ['casa', 'departamento', 'terreno', 'local', 'otro'],
  tiers: ['super_ganga', 'muy_bueno', 'bueno', 'aceptable'],
  districts: [],
}

// Mismo criterio que remaju-dashboard/src/lib/matching.ts
const DISTRICT_ALIAS = {
  SMP: 'SAN MARTIN DE PORRES',
  VES: 'VILLA EL SALVADOR',
  VMT: 'VILLA MARIA DEL TRIUNFO',
  SJL: 'SAN JUAN DE LURIGANCHO',
  CDB: 'CERCADO DE LIMA',
  SJM: 'SAN JUAN DE MIRAFLORES',
}

function normalize (s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
}

function expandAlias (d) {
  const n = normalize(d)
  return DISTRICT_ALIAS[n] || n
}

function districtMatches (auction, districts) {
  if (!districts || !districts.length) return true
  const raw = normalize(auction.location_district || auction.location_raw || '')
  if (!raw) return false
  return districts.some(d => {
    const expanded = expandAlias(d)
    return raw.includes(expanded) || expanded.includes(raw)
  })
}

function toFiltros (row) {
  if (!row) return DEFAULT_FILTROS
  return {
    max_price_usd: row.max_price_usd || DEFAULT_FILTROS.max_price_usd,
    property_types: row.property_types?.length ? row.property_types : DEFAULT_FILTROS.property_types,
    tiers: row.tiers?.length ? row.tiers : DEFAULT_FILTROS.tiers,
    districts: row.districts || [],
  }
}

function passesFilters (auction, f) {
  if (!auction.price_usd || auction.price_usd > f.max_price_usd) return false
  if (!f.tiers.includes(auction.price_usd_tier)) return false
  if (!f.property_types.includes(auction.property_type)) return false
  if (!districtMatches(auction, f.districts)) return false
  return true
}

function isSubscriptionActive (user) {
  const now = new Date()
  if (user.subscription_status === 'active') {
    return !user.subscription_ends_at || new Date(user.subscription_ends_at) > now
  }
  if (user.subscription_status === 'trial') {
    return !user.trial_ends_at || new Date(user.trial_ends_at) > now
  }
  return false
}

function html (s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
}

function phaseLabel (phase) {
  const p = String(phase || '').toUpperCase()
  if (p.includes('TERCERA')) return '3ra convocatoria'
  if (p.includes('SEGUNDA')) return '2da convocatoria'
  if (p.includes('PRIMERA')) return '1ra convocatoria'
  return ''
}

function formatAuction (auction) {
  const lines = [
    `${TIER_LABEL[auction.price_usd_tier] || '🟢 Remate'} — <b>Remate judicial${auction.location_department ? ' en ' + html(auction.location_department) : ''}</b>`,
    `💰 <b>$${Math.round(auction.price_usd).toLocaleString('en-US')} USD</b>`,
    `📍 ${html(auction.location_district || auction.location_department || 'Lima')}`,
    `${TYPE_LABEL[auction.property_type] || '🏗️ Inmueble'}${phaseLabel(auction.auction_phase) ? ' · ' + html(phaseLabel(auction.auction_phase)) : ''}`,
  ]
  if (auction.area_m2) lines.push(`📐 ${Math.round(auction.area_m2)} m²`)
  if (auction.auction_date) lines.push(`📅 Remate: ${html(String(auction.auction_date).slice(0, 10))}`)
  if (auction.title) lines.push(`📋 ${html(auction.title).slice(0, 160)}`)

  const links = []
  if (auction.detail_url) links.push(`<a href="${html(auction.detail_url)}">Ver en REMAJU</a>`)
  if (DASHBOARD) links.push(`<a href="${DASHBOARD}/dashboard">Mi panel</a>`)
  if (links.length) lines.push('', links.join(' · '))

  return lines.join('\n')
}

function sleep (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function sendToChat (chatId, text) {
  if (!BOT_TOKEN) return false

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
      })

      if (res.ok) return true

      const data = await res.json().catch(() => ({}))
      if (res.status === 429 && data?.parameters?.retry_after && attempt === 0) {
        await sleep((data.parameters.retry_after + 1) * 1000)
        continue
      }
      logger.warn('Telegram sendMessage falló', { chat_id: chatId, status: res.status, description: data?.description })
      return false
    } catch (err) {
      if (attempt === 0) { await sleep(500); continue }
      logger.warn('Telegram sendMessage error', { chat_id: chatId, error: err.message })
      return false
    }
  }
  return false
}

// Envía las alertas de los remates nuevos a los usuarios con Telegram
// conectado y suscripción vigente. Devuelve cuántas se enviaron.
async function dispatchAlerts (auctions, { runId } = {}) {
  // Por ahora Telegram es solo para el admin. Las alertas a usuarios finales
  // quedan implementadas pero apagadas hasta poner ALERTS_TO_USERS=true en el
  // .env del servidor y recrear el contenedor.
  if (String(process.env.ALERTS_TO_USERS || '').toLowerCase() !== 'true') {
    return { alertsSent: 0, usersNotified: 0, reason: 'alertas a usuarios desactivadas' }
  }
  if (!process.env.DATABASE_URL) return { alertsSent: 0, usersNotified: 0, reason: 'sin DATABASE_URL' }
  if (!BOT_TOKEN) return { alertsSent: 0, usersNotified: 0, reason: 'sin Telegram' }
  if (!Array.isArray(auctions) || !auctions.length) return { alertsSent: 0, usersNotified: 0 }

  const users = await q(
    `select id, telegram_id, first_name, subscription_status, trial_ends_at, subscription_ends_at
     from remaju_users
     where telegram_id is not null and active = true`
  )
  const activeUsers = users.filter(isSubscriptionActive)
  if (!activeUsers.length) return { alertsSent: 0, usersNotified: 0 }

  const filters = await q('select * from remaju_filters')
  const filterByUser = new Map(filters.map(f => [f.user_id, f]))

  const already = await q(
    `select user_id, auction_external_id
     from remaju_alert_log
     where channel = 'telegram' and user_id = any($1::uuid[])`,
    [activeUsers.map(u => u.id)]
  )
  const sent = new Set(already.map(r => `${r.user_id}:${r.auction_external_id}`))

  let alertsSent = 0
  let usersNotified = 0

  for (const user of activeUsers) {
    const filtros = toFiltros(filterByUser.get(user.id))
    const candidates = auctions
      .filter(a => passesFilters(a, filtros) && !sent.has(`${user.id}:${a.external_id}`))
      .sort((a, b) => a.price_usd - b.price_usd)
      .slice(0, MAX_PER_USER)

    let sentToUser = 0
    for (const auction of candidates) {
      const text = formatAuction(auction)
      if (await sendToChat(user.telegram_id, text)) {
        await q(
          `insert into remaju_alert_log (user_id, auction_external_id, channel, trigger, message_text)
           values ($1, $2, 'telegram', 'daily_digest', $3)
           on conflict (user_id, auction_external_id, channel) do nothing`,
          [user.id, auction.external_id, text.slice(0, 1000)]
        )
        sentToUser++
        alertsSent++
      }
      await sleep(SEND_DELAY)
    }
    if (sentToUser) usersNotified++
  }

  logger.info('Alertas despachadas', { runId, alertsSent, usersNotified, candidates: auctions.length })
  return { alertsSent, usersNotified }
}

async function notifyAdminRun ({ status, runId, stats = {}, dispatch = {}, error = null, reason = 'error', ip = null }) {
  if (!BOT_TOKEN || !ADMIN_CHAT) return false

  const lines = []
  if (status === 'success') {
    lines.push('📊 <b>REMAJU — Scraping completado</b>', '')
    lines.push(`📄 Páginas: <b>${stats.pagesScraped ?? 0}</b>`)
    lines.push(`🔎 Registros: <b>${stats.recordsFound ?? 0}</b>`)
    lines.push(`🆕 Nuevos: <b>${stats.newRecords ?? 0}</b>`)
    lines.push(`🔄 Actualizados: <b>${stats.updatedRecords ?? 0}</b>`)
    lines.push(`🎯 Bajo filtro: <b>${stats.qualifying ?? 0}</b>`)
    lines.push(`📨 Alertas: <b>${dispatch.alertsSent ?? 0}</b> a <b>${dispatch.usersNotified ?? 0}</b> usuario(s)`)
    if (stats.durationMs) lines.push(`⏱ ${Math.round(stats.durationMs / 60000)} min`)
  } else if (reason === 'radware') {
    lines.push('🛡️ <b>REMAJU — El portal bloqueó la IP del servidor</b>', '')
    if (ip) lines.push(`🌐 IP de salida: <code>${html(ip)}</code>`)
    lines.push('Radware (bot manager) exige captcha a esta IP, por eso no se pudo leer la tabla de remates.')
    lines.push('El portal está en línea; no se guardó ni se envió nada. Se reintentará en la próxima corrida.')
    lines.push('')
    lines.push(`Detalle: <code>${html(String(error || '')).slice(0, 200)}</code>`)
  } else {
    lines.push('⚠️ <b>REMAJU — Scraping falló</b>', '')
    lines.push(`❌ ${html(String(error || 'Error desconocido')).slice(0, 300)}`)
    lines.push('')
    lines.push('Si es captcha de Radware, el portal está bloqueando la IP del servidor.')
  }

  if (DASHBOARD) lines.push('', `<a href="${DASHBOARD}/dashboard">Abrir panel</a>`)
  return sendToChat(ADMIN_CHAT, lines.join('\n'))
}

module.exports = {
  dispatchAlerts,
  notifyAdminRun,
  formatAuction,
  passesFilters,
  toFiltros,
  isSubscriptionActive,
}
