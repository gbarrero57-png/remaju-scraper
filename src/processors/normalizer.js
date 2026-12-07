const { createHash } = require('crypto')

const PROPERTY_TYPE_MAP = {
  'DEPARTAMENTO': 'departamento', 'DEPTO': 'departamento', 'DPTO': 'departamento', 'FLAT': 'departamento',
  'CASA': 'casa', 'VIVIENDA': 'casa', 'INMUEBLE': 'casa',
  'TERRENO': 'terreno', 'LOTE': 'terreno', 'SOLAR': 'terreno', 'PREDIO': 'terreno',
  'LOCAL COMERCIAL': 'local', 'LOCAL': 'local', 'TIENDA': 'local', 'OFICINA': 'local'
}

// Distritos de Lima y Callao para detección
const LIMA_DISTRICTS = [
  'CARABAYLLO','COMAS','INDEPENDENCIA','LOS OLIVOS','PUENTE PIEDRA','SAN MARTIN DE PORRES','SMP',
  'ANCÓN','SANTA ROSA','ANCON',
  'ATE','CHACLACAYO','CIENEGUILLA','EL AGUSTINO','LA MOLINA','LURIGANCHO','SAN JUAN DE LURIGANCHO','SJL',
  'SANTA ANITA',
  'BARRANCO','CHORRILLOS','LURÍN','LURIN','PACHACAMAC','PUCUSANA','PUNTA HERMOSA','PUNTA NEGRA',
  'SAN BARTOLO','SANTA MARIA DEL MAR','VILLA EL SALVADOR','VES','VILLA MARIA DEL TRIUNFO',
  'BREÑA','LIMA CERCADO','CERCADO DE LIMA','LA VICTORIA','LINCE','PUEBLO LIBRE','RIMAC','RÍMAC',
  'SAN BORJA','SAN ISIDRO','SAN LUIS','SAN MIGUEL','SANTIAGO DE SURCO','SURCO','SURQUILLO',
  'JESÚS MARÍA','JESUS MARIA','MAGDALENA DEL MAR','MAGDALENA','MIRAFLORES',
  'CALLAO','BELLAVISTA','CARMEN DE LA LEGUA','LA PERLA','VENTANILLA'
]

function detectPropertyType (text) {
  if (!text) return 'otro'
  const upper = text.toUpperCase()
  for (const [key, val] of Object.entries(PROPERTY_TYPE_MAP)) {
    if (upper.includes(key)) return val
  }
  return 'otro'
}

function detectLimaDistrict (record) {
  const locRaw = (record.location_raw || '').toUpperCase().trim()
  const source = locRaw || ''
  if (!source) return null

  // Match distrito específico primero (más útil que "LIMA" genérico).
  for (const d of LIMA_DISTRICTS) {
    if (d === 'LIMA' || d === 'LIMA CERCADO' || d === 'CERCADO DE LIMA') continue
    if (source.includes(d)) return d
  }
  if (source.includes('LIMA') || source.includes('CERCADO DE LIMA')) return 'LIMA'
  return null
}

function isLimaProperty (record) {
  const locRaw = (record.location_raw || '').toUpperCase().trim()

  if (locRaw) {
    if (locRaw.includes('LIMA') || locRaw.includes('CALLAO')) return true
    if (LIMA_DISTRICTS.some(d => locRaw.includes(d))) return true
    // location_raw existe pero no es Lima/Callao (ej. AYACUCHO, TRUJILLO).
    return false
  }

  // Sin location_raw: usar la descripción solo con distritos conocidos o CALLAO.
  // NO usar la palabra suelta "LIMA": aparece en boilerplate legal
  // ("ZONA REGISTRAL DE LIMA", "SUNARP LIMA") y genera falsos positivos.
  const text = `${record.description || ''} ${record.raw_text || ''}`.toUpperCase()
  if (/\bCALLAO\b/.test(text)) return true
  return LIMA_DISTRICTS.some(d => {
    if (!d || d.length < 4) return false
    if (d === 'LIMA' || d === 'LIMA CERCADO' || d === 'CERCADO DE LIMA') return false
    const re = new RegExp(`\\b${d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
    return re.test(text)
  })
}

function extractAreaM2 (text) {
  if (!text) return null
  const match = text.match(/(\d+(?:[,\.]\d+)?)\s*(?:m[\s²2]|metros?\s*cuadrados?)/i)
  if (!match) return null
  return parseFloat(match[1].replace(',', '.'))
}

function determineTier (priceUsd) {
  if (priceUsd < 40000)  return 'super_ganga'
  if (priceUsd < 60000)  return 'muy_bueno'
  if (priceUsd < 75000)  return 'bueno'
  if (priceUsd <= 90000) return 'aceptable'
  return 'fuera_rango'
}

function makeId (source, externalId) {
  return createHash('sha256')
    .update(`${source}::${externalId}`)
    .digest('hex')
    .substring(0, 32)
}

function normalize (s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
}

function normalizeRecord (raw, source = 'remaju') {
  try {
    if (!raw.price_original || isNaN(raw.price_original)) return null

    const now       = new Date().toISOString()
    const allText   = raw.raw_text || raw.description || ''
    const propType  = detectPropertyType(allText)
    const district  = detectLimaDistrict(raw)
    const areaM2    = extractAreaM2(allText)

    // Usar remate_num como external_id — es el identificador oficial del portal
    const externalId = raw.remate_num
      ? `REMAJU-${raw.remate_num}`
      : raw.external_id

    return {
      id:                  makeId(source, externalId),
      source,
      external_id:         externalId,
      expediente:          null,   // se obtiene en la vista de detalle (fase 2)
      juzgado:             null,
      title:               `Remate N° ${raw.remate_num || '?'} - ${raw.convocatoria || ''}`.trim(),
      description:         (raw.description || allText).substring(0, 600),
      property_type:       propType,
      property_type_raw:   null,
      location_department: (() => {
        if (isLimaProperty(raw)) {
          const txt = normalize((raw.location_raw||'')+' '+(raw.raw_text||'')+' '+(raw.description||''));
          if (txt.includes('CALLAO') || detectLimaDistrict(raw) === 'CALLAO') return 'CALLAO';
          return 'LIMA';
        }
        const loc = normalize(raw.location_raw || '');
        const DEPS = ['AMAZONAS','ANCASH','APURIMAC','AREQUIPA','AYACUCHO','CAJAMARCA','CUSCO','HUANCAVELICA','HUANUCO','ICA','JUNIN','LA LIBERTAD','LAMBAYEQUE','LORETO','MADRE DE DIOS','MOQUEGUA','PASCO','PIURA','PUNO','SAN MARTIN','TACNA','TUMBES','UCAYALI'];
        for (const dep of DEPS) { if (loc === dep || loc.includes(dep)) return dep; }
        const all = normalize((raw.raw_text||'')+' '+(raw.description||''));
        for (const dep of DEPS) { const re = new RegExp('\\b'+dep.replace(/ /g,'\\s+')+'\\b'); if (re.test(all)) return dep; }
        return null;
      })(),
      location_province:   isLimaProperty(raw) ? (normalize((raw.location_raw||'')+' '+(raw.raw_text||'')).includes('CALLAO') ? 'CALLAO' : 'LIMA') : null,
      location_district:   district,
      location_raw:        raw.location_raw || null,
      area_m2:             areaM2,
      price_original:      raw.price_original,
      currency_original:   raw.currency_original || 'PEN',
      exchange_rate:       null,
      price_usd:           raw.currency_original === 'USD' ? raw.price_original : null,
      price_usd_tier:      null,
      auction_phase:       raw.auction_phase || null,
      auction_date:        raw.auction_date  || null,
      detail_url:          null,
      images:              '[]',
      raw_data:            JSON.stringify({ remate_num: raw.remate_num, location: raw.location_raw }),
      price_history:       '[]',
      first_seen_at:       now,
      last_seen_at:        now,
      status:              'active',
      alerted:             0,
      alert_count:         0
    }
  } catch {
    return null
  }
}

module.exports = { normalizeRecord, determineTier, makeId, isLimaProperty }
