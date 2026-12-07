/**
 * Detección del challenge de Radware Bot Manager (perfdrive).
 *
 * Cuando el portal considera sospechosa la IP de salida, responde 302 a
 * validate.perfdrive.com y sirve una "Radware Captcha Page" en lugar de la
 * tabla de remates. Sin esta detección el fallo se reporta como un timeout
 * genérico de `waitForSelector`, que no dice nada útil al admin.
 */

const CHALLENGE_URL_RE   = /perfdrive\.com|validate\.perfdrive/i
const CHALLENGE_TITLE_RE = /radware|captcha/i

class BotChallengeError extends Error {
  constructor ({ url, title } = {}) {
    const where = (() => {
      try { return new URL(url).host } catch { return url || 'desconocido' }
    })()
    super(`El portal redirigió al captcha de Radware (${where}); la IP del servidor está bloqueada`)
    this.name  = 'BotChallengeError'
    this.code  = 'RADWARE_BLOCK'
    this.url   = url
    this.title = title
  }
}

function isChallenge ({ url = '', title = '' } = {}) {
  return CHALLENGE_URL_RE.test(url) || CHALLENGE_TITLE_RE.test(title)
}

/**
 * Inspecciona la página actual y lanza BotChallengeError (code=RADWARE_BLOCK)
 * si Radware está pidiendo captcha. Si no, devuelve los datos observados.
 */
async function assertNoChallenge (page) {
  let url = ''
  let title = ''
  try { url = page.url() || '' } catch {}
  try { title = (await page.title()) || '' } catch {}

  if (isChallenge({ url, title })) {
    throw new BotChallengeError({ url, title })
  }
  return { url, title }
}

module.exports = { BotChallengeError, isChallenge, assertNoChallenge }
