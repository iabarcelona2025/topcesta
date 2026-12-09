/* ============================================================
   CestaViva · live.js
   Fuente de precios:
   1) Proxy EN VIVO en tiempo real (si el usuario configura uno en ⚙️).
   2) Catálogo diario actualizado (data/precios-actualizados.json),
      generado automáticamente cada día por GitHub Actions sin
      requerir configuración ni proxy externo.
   3) Respaldo de precios de referencia (DEMO) para cadenas sin dato.
   ============================================================ */

'use strict';

const PriceSource = (() => {

  const LS_KEY = 'cestaviva.settings';
  const LIVE_TIMEOUT_MS = 6000;
  const SNAPSHOT_URL = 'data/precios-actualizados.json';

  const defaultSettings = {
    proxyBase: '',          // p. ej. https://precios.mi-dominio.workers.dev
    liveEnabled: true       // intentar consultas en vivo cuando haya proxy
  };

  let settings = loadSettings();
  let snapshot = null;       // { updatedAt, postalCode, chains, count, items }
  let snapshotByChain = {};  // { mercadona: [...], dia: [...], ... }
  let snapshotPromise = null;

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

  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s.,]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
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

  /* Carga el snapshot diario generado por GitHub Actions (mismo origen, sin CORS) */
  async function loadSnapshot() {
    if (snapshot) return snapshot;
    if (snapshotPromise) return snapshotPromise;
    if (typeof fetch !== 'function' || typeof window === 'undefined') return null;

    snapshotPromise = (async () => {
      try {
        const res = await fetchWithTimeout(SNAPSHOT_URL + '?t=' + Date.now(), { cache: 'no-store' }, LIVE_TIMEOUT_MS);
        if (!res.ok) return null;
        const data = await res.json();
        if (!data || !Array.isArray(data.items) || !data.items.length) return null;
        indexSnapshot(data);
        return snapshot;
      } catch (e) {
        return null;
      }
    })();
    return snapshotPromise;
  }

  function indexSnapshot(data) {
    snapshot = data;
    snapshotByChain = {};
    data.items.forEach(item => {
      if (!item || !item.c || !item.n || typeof item.p !== 'number') return;
      const enriched = Object.assign({}, item, {
        _norm: norm([item.b || '', item.n, item.u || ''].join(' ')),
        _compactFmt: norm(item.u || '' + ' ' + item.n).replace(/,/g, '.').replace(/\s+/g, '')
      });
      if (!snapshotByChain[item.c]) snapshotByChain[item.c] = [];
      snapshotByChain[item.c].push(enriched);
    });
  }

  function getSnapshotMeta() {
    if (!snapshot) return null;
    return {
      updatedAt: snapshot.updatedAt || null,
      postalCode: snapshot.postalCode || null,
      chains: snapshot.chains || [],
      count: snapshot.count || (snapshot.items ? snapshot.items.length : 0)
    };
  }

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function hasWordPrefix(text, token) {
    if (!token) return false;
    return new RegExp('(?:^|[\\s.,\\-/])' + escapeRe(token)).test(text);
  }

  function matchesSmartTokens(text, tokens) {
    if (!tokens.length) return false;
    const compact = text.replace(/[\s-]+/g, '');
    for (let i = 0; i < tokens.length; ) {
      const t = tokens[i];
      if (i + 1 < tokens.length && hasWordPrefix(text, t + tokens[i + 1])) {
        i += 2;
      } else if (hasWordPrefix(text, t)) {
        i += 1;
      } else if (t.length >= 6 && compact.indexOf(t) !== -1) {
        i += 1;
      } else {
        return false;
      }
    }
    return true;
  }

  /* Busca en el snapshot diario el producto exacto para UNA cadena */
  function queryChainSnapshot(chainId, product, variant) {
    const items = snapshotByChain[chainId];
    if (!items || !items.length) return null;

    const params = buildLiveQueryParams(product, variant);
    const ean = params.ean;

    // 1) Coincidencia exacta por EAN-13
    if (ean && ean.length === 13) {
      const byEan = items.find(it => it.e === ean);
      if (byEan) {
        return {
          status: 'ok',
          source: 'live',
          price: byEan.p,
          title: byEan.n,
          brand: byEan.b || params.brand || null,
          url: byEan.url || null
        };
      }
    }

    // 2) Coincidencia por términos clave (marca + nombre base)
    const rawText = product.adHoc
      ? (product.baseName || product.name || '')
      : [params.brand, product.baseName || product.name || ''].filter(Boolean).join(' ');
    const tokens = norm(rawText).split(' ').filter(t => t.length >= 2);
    if (!tokens.length) return null;

    const compactFmt = norm(params.format || '').replace(/,/g, '.').replace(/\s+/g, '');
    let best = null;
    let bestScore = 0;

    for (const it of items) {
      if (!matchesSmartTokens(it._norm, tokens)) continue;

      let score = tokens.length * 10;
      if (compactFmt && it._compactFmt.indexOf(compactFmt) !== -1) score += 15;
      score -= Math.min(5, it.n.length / 40);

      if (score > bestScore) {
        bestScore = score;
        best = it;
      }
    }

    if (!best) return null;
    return {
      status: 'ok',
      source: 'live',
      price: best.p,
      title: best.n,
      brand: best.b || params.brand || null,
      url: best.url || null
    };
  }

  /* Búsqueda inteligente en el catálogo diario actualizado (agrupa variantes por nombre + formato) */
  function searchSnapshot(query, limit) {
    if (!snapshot || !snapshot.items || !snapshot.items.length) return [];
    const tokens = norm(query).split(' ').filter(t => t.length >= 2);
    if (!tokens.length) return [];

    const max = limit || 12;
    const grouped = new Map();

    Object.keys(snapshotByChain).forEach(chainId => {
      snapshotByChain[chainId].forEach(it => {
        if (!matchesSmartTokens(it._norm, tokens)) return;
        const key = norm(it.n + ' ' + (it.u || ''));
        let entry = grouped.get(key);
        if (!entry) {
          const score = tokens.length * 10 + (it._norm.startsWith(tokens[0]) ? 5 : 0);
          entry = {
            item: it,
            chains: new Set([chainId]),
            minPrice: it.p,
            score
          };
          grouped.set(key, entry);
        } else {
          entry.chains.add(chainId);
          if (it.p < entry.minPrice) entry.minPrice = it.p;
        }
      });
    });

    const list = Array.from(grouped.values()).map(g => Object.assign({}, g.item, {
      _chains: Array.from(g.chains),
      _minPrice: g.minPrice,
      _score: g.score + (g.chains.length > 1 ? 8 : 0)
    }));

    list.sort((a, b) => b._score - a._score || a._minPrice - b._minPrice);
    return list.slice(0, max);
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
    // 1) Si hay proxy en tiempo real configurado, consultarlo primero
    if (settings.proxyBase && settings.liveEnabled) {
      const params = buildLiveQueryParams(product, variant);
      const url = settings.proxyBase.replace(/\/+$/, '') + '/' + encodeURIComponent(chainId) +
        '?ean=' + encodeURIComponent(params.ean) +
        '&q=' + encodeURIComponent(params.q) +
        '&format=' + encodeURIComponent(params.format) +
        '&brand=' + encodeURIComponent(params.brand);
      try {
        const res = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json' } }, LIVE_TIMEOUT_MS);
        if (res.ok) {
          const data = await res.json();
          if (data && !data.error) {
            if (data.found === false) return { status: 'na', source: 'live', title: data.title || null };
            const price = data.price != null ? Number(data.price) : NaN;
            if (isFinite(price) && price > 0) {
              return {
                status: 'ok', source: 'live',
                price,
                title: data.title || null,
                brand: data.brand || null,
                url: data.url || null
              };
            }
          }
        }
      } catch (e) { /* continuar al snapshot diario */ }
    }

    // 2) Respaldo automático: snapshot diario actualizado por GitHub Actions
    await loadSnapshot();
    const snapHit = queryChainSnapshot(chainId, product, variant);
    if (snapHit) return snapHit;

    return { status: 'error' };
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
    loadSnapshot, indexSnapshot, getSnapshotMeta, queryChainSnapshot, searchSnapshot,
    buildLiveQueryParams, queryChainLive,
    hasSnapshot() { return !!(snapshot && snapshot.items && snapshot.items.length); },
    isLiveConfigured() { return (!!settings.proxyBase && !!settings.liveEnabled) || !!(snapshot && snapshot.items && snapshot.items.length); }
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PriceSource };
}
