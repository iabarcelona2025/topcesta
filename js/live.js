/* ============================================================
   CestaViva · live.js
   Fuente de precios: consultas EN VIVO (por cadena) con respaldo
   de precios de referencia (DEMO) cuando no hay proxy configurado.

   Arquitectura de consulta en vivo:
   - Las webs de los supermercados (Mercadona, Carrefour, Lidl…)
     bloquean peticiones directas desde el navegador (CORS / anti-bot),
     por lo que el modo EN VIVO se realiza a través de un PROXY de
     precios desplegado por el usuario (ver worker/price-proxy.example.js
     y README.md). Contrato:
       GET {base}/{cadena}?ean=…&q=…&format=…&brand=…
       → { found: true, title, brand, price, unit, url } | { found: false }
   - Cada consulta devuelve SIEMPRE el origen del dato ('live' | 'demo')
     y la hora de verificación, para máxima transparencia en la UI.
   ============================================================ */

'use strict';

const PriceSource = (() => {

  const LS_KEY = 'cestaviva.settings';
  const LIVE_TIMEOUT_MS = 6000;

  const defaultSettings = {
    proxyBase: '',          // p. ej. https://precios.mi-dominio.workers.dev
    liveEnabled: true       // intentar consultas en vivo cuando haya proxy
  };

  let settings = loadSettings();

  function loadSettings() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) return Object.assign({}, defaultSettings, JSON.parse(raw));
    } catch (e) { /* noop */ }
    return Object.assign({}, defaultSettings);
  }

  function saveSettings() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch (e) { /* noop */ }
  }

  function getSettings() { return Object.assign({}, settings); }

  function updateSettings(patch) {
    settings = Object.assign({}, settings, patch);
    saveSettings();
  }

  async function fetchWithTimeout(url, opts, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
    } finally {
      clearTimeout(t);
    }
  }

  /* Construye los parámetros de consulta para el proxy (marca exacta o MDD) */
  function buildLiveQueryParams(product, variant) {
    const ean = (variant && variant.ean) || product.ean || '';
    const brand = (variant && variant.brand) || product.brand || '';
    const baseLabel = product.baseName || product.name || '';
    const format = product.format || '';
    const q = [brand, baseLabel, format].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    return { ean, q, format, brand };
  }

  /* Consulta en vivo a la web de UNA cadena a través del proxy.
     Devuelve { status:'ok', price, title, brand, url, source:'live' }
          o  { status:'na' } si la cadena no comercializa el producto
          o  { status:'error' } si la consulta no pudo realizarse.     */
  async function queryChainLive(chainId, product, variant) {
    if (!settings.proxyBase || !settings.liveEnabled) return { status: 'error' };
    const params = buildLiveQueryParams(product, variant);
    const url = settings.proxyBase.replace(/\/+$/, '') + '/' + encodeURIComponent(chainId) +
      '?ean=' + encodeURIComponent(params.ean) +
      '&q=' + encodeURIComponent(params.q) +
      '&format=' + encodeURIComponent(params.format) +
      '&brand=' + encodeURIComponent(params.brand);
    try {
      const res = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json' } }, LIVE_TIMEOUT_MS);
      if (!res.ok) return { status: 'error' };
      const data = await res.json();
      if (data && data.error) return { status: 'error' };
      if (data && data.found === false) return { status: 'na', source: 'live', title: data.title || null };
      const price = data && data.price != null ? Number(data.price) : NaN;
      if (data && isFinite(price) && price > 0) {
        return {
          status: 'ok', source: 'live',
          price,
          title: data.title || null,
          brand: data.brand || null,
          url: data.url || null
        };
      }
      return { status: 'error' };
    } catch (e) {
      return { status: 'error' };
    }
  }

  /* Prueba de salud del proxy: GET {base}/_health (sin guardar ajustes) */
  async function testProxy(overrideBase) {
    const base = (overrideBase !== undefined ? String(overrideBase) : settings.proxyBase).trim();
    if (!base) return { ok: false, message: 'Configura primero la URL del proxy.' };
    if (!/^https?:\/\//i.test(base)) return { ok: false, message: 'La URL debe empezar por http:// o https://' };
    const url = base.replace(/\/+$/, '') + '/_health';
    try {
      const res = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json' } }, LIVE_TIMEOUT_MS);
      if (!res.ok) return { ok: false, message: 'El proxy respondió con estado HTTP ' + res.status + '.' };
      const data = await res.json().catch(() => ({}));
      return { ok: true, message: 'Conexión correcta con el proxy de precios en vivo.' + (data.version ? ' (v' + data.version + ')' : '') };
    } catch (e) {
      return { ok: false, message: 'No se pudo conectar con el proxy (' + (e.name === 'AbortError' ? 'tiempo de espera agotado' : 'error de red') + ').' };
    }
  }

  return {
    getSettings, updateSettings, testProxy,
    buildLiveQueryParams, queryChainLive,
    isLiveConfigured() { return !!settings.proxyBase && !!settings.liveEnabled; }
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PriceSource };
}
