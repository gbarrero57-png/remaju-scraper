const logger      = require('../../utils/logger')
const { humanDelay, withRetry } = require('../../utils/retry')
const { extractPage, hasNextPage, getTotalRecords } = require('./extractor')
const { assertNoChallenge } = require('./challenge')

const REMAJU_URL = 'https://remaju.pj.gob.pe/remaju/pages/publico/remateExterno.xhtml'
const TIMEOUT    = parseInt(process.env.SCRAPER_PAGE_TIMEOUT_MS) || 30000

// Pausa entre páginas: más lenta a propósito para reducir la huella de bot
// (el portal aplica Radware Bot Manager).
const PAGE_DELAY_MIN = parseInt(process.env.SCRAPER_PAGE_DELAY_MIN_MS) || 4000
const PAGE_DELAY_MAX = parseInt(process.env.SCRAPER_PAGE_DELAY_MAX_MS) || 7000

async function navigateAndScrape (page, filters = {}, knownIds = new Set()) {
  const {
    maxPages  = parseInt(process.env.SCRAPER_MAX_PAGES) || 120,
    deltaMode = true
  } = filters

  const allRecords = []
  const seenIds    = new Set()
  let pagesScraped = 0

  logger.info('Navegando a REMAJU...', { url: REMAJU_URL })

  await withRetry(async () => {
    await page.goto(REMAJU_URL, { waitUntil: 'networkidle', timeout: 60000 })
  }, { label: 'goto REMAJU' })

  // Si Radware pide captcha, fallar de inmediato con un error explícito
  // (RADWARE_BLOCK) en vez de esperar 30-60s a un selector que no va a llegar.
  await assertNoChallenge(page)
  await waitForGrid(page)
  await humanDelay(2000, 3000)

  // Intentar cambiar a 12 items por página (control del paginador, no captcha).
  // IMPORTANTE: tras cambiar el tamaño, PrimeFaces re-renderiza la tabla y las
  // tarjetas pueden desaparecer momentáneamente. Hay que esperar a que vuelvan.
  const sizeChanged = await setPageSize(page, 12)
  await humanDelay(1500, 2500)
  if (sizeChanged) {
    try {
      await waitForGrid(page)
    } catch (err) {
      if (err.code === 'RADWARE_BLOCK') throw err
      logger.warn('Sin tarjetas tras cambiar tamaño de página; recargando una vez', { error: err.message })
      await withRetry(async () => {
        await page.goto(REMAJU_URL, { waitUntil: 'networkidle', timeout: 60000 })
      }, { label: 'reload REMAJU tras page-size', attempts: 2 })
      await assertNoChallenge(page)
      await waitForGrid(page)
      await humanDelay(1500, 2500)
    }
  } else {
    await page.waitForSelector('.ui-datagrid-column', { timeout: TIMEOUT }).catch(() => {})
  }

  const total = await getTotalRecords(page)
  logger.info('Página cargada', { totalRecords: total, pageSizeSet: sizeChanged })

  // ── LOOP DE PAGINACIÓN ─────────────────────────────────────
  let stopEarly    = false
  let currentPage  = 1

  while (pagesScraped < maxPages && !stopEarly) {
    logger.info(`Extrayendo página ${currentPage}...`)

    const pageRecords = await withRetry(
      () => extractPage(page),
      { label: `extractPage(${currentPage})` }
    )

    if (!pageRecords.length) {
      logger.warn('Página sin tarjetas, deteniendo')
      break
    }

    pagesScraped++

    let newOnPage = 0
    for (const record of pageRecords) {
      if (deltaMode && knownIds.has(record.external_id)) {
        logger.info('Modo delta: remate ya conocido, deteniendo', { id: record.external_id })
        stopEarly = true
        break
      }
      // Evitar duplicados dentro de la misma corrida (el paginador puede repetir página)
      if (seenIds.has(record.external_id)) continue
      seenIds.add(record.external_id)
      allRecords.push(record)
      newOnPage++
    }

    if (stopEarly) break

    // Si la página no aportó ningún registro nuevo, el paginador está devolviendo
    // la misma página: cortar para no recorrer cientos de páginas idénticas.
    if (newOnPage === 0) {
      logger.warn('Página sin registros nuevos (paginador repetido), deteniendo', { page: currentPage })
      break
    }

    const hasNext = await hasNextPage(page)
    if (!hasNext) {
      logger.info('No hay más páginas')
      break
    }

    try {
      await goToNextPage(page)
    } catch (err) {
      logger.warn('Error navegando a siguiente página, terminando paginación', { error: err.message })
      break
    }
    await humanDelay(PAGE_DELAY_MIN, PAGE_DELAY_MAX)
    currentPage++
  }

  logger.info('Scraping completado', { pagesScraped, recordsFound: allRecords.length })
  return { records: allRecords, pagesScraped, totalRecords: total }
}

// Espera la tabla; si no aparece, comprueba si en realidad es el captcha de
// Radware (así el error final dice RADWARE_BLOCK y no un timeout genérico).
async function waitForGrid (page) {
  try {
    await page.waitForSelector('.ui-datagrid-column', { timeout: TIMEOUT })
  } catch (err) {
    await assertNoChallenge(page)
    throw err
  }
}

async function setPageSize (page, size) {
  try {
    // Selector confirmado por diagnóstico: el select de filas por página
    const sel = 'select[name="formBuscarRemateExterno:listaRemate_rppDD"]'
    const el  = await page.$(sel)
    if (!el) {
      logger.warn('No se encontró selector de tamaño de página')
      return false
    }
    const before = await page.$eval(sel, s => s.value).catch(() => null)
    if (String(before) === String(size)) {
      logger.info(`Página ya estaba en ${size} items`)
      return false
    }
    await el.selectOption(String(size))
    await page.waitForLoadState('networkidle', { timeout: TIMEOUT }).catch(() => {})
    logger.info(`Página configurada a ${size} items`, { before })
    return true
  } catch (err) {
    logger.warn('Error configurando tamaño de página', { error: err.message })
    return false
  }
}

async function goToNextPage (page) {
  await withRetry(async () => {
    // Use page.evaluate click — same JS engine as hasNextPage, avoids race with page.$()
    const clicked = await page.evaluate(() => {
      const SELECTORS = [
        '[id*="listaRemate"] .ui-paginator-next:not(.ui-state-disabled)',
        '.ui-paginator-next:not(.ui-state-disabled)',
        '.ui-paginator-next[aria-disabled="false"]',
        '.ui-paginator-next:not([aria-disabled="true"])'
      ]
      for (const sel of SELECTORS) {
        const btn = document.querySelector(sel)
        if (btn) { btn.click(); return true }
      }
      return false
    })
    if (!clicked) throw new Error('Botón siguiente no encontrado')
    await page.waitForLoadState('networkidle', { timeout: TIMEOUT }).catch(() => {})
    await waitForGrid(page)
  }, { label: 'goToNextPage', attempts: 2 })
}

module.exports = { navigateAndScrape }
