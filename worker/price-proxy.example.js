/* ============================================================
   CestaViva · price-proxy.example.js
   Proxy de PRECIOS EN VIVO desplegable (p. ej. Cloudflare Workers).

   Por qué es necesario: las webs de los supermercados bloquean
   las peticiones directas desde el navegador (CORS + anti-bot),
   así que el modo EN VIVO consulta este proxy, que sí puede
   acceder a sus webs/APIs desde un servidor.

   Despliegue (Cloudflare Workers):
     npm create cloudflare@latest precios-cestaviva
     copia este archivo como src/index.js  →  npx wrangler deploy
   Después, pega la URL del worker en ⚙️ dentro de la web.

   Contrato que debe cumplir (JSON):
     GET /{cadena}?ean=…&q=…&format=…&brand=…
       200 → { found: true,  title, brand, price, unit, url }
           | { found: false }
     GET /_health → { ok: true, version: "1" }
   ============================================================ */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};

// Catálogos/URLs de cada cadena (mantener al día es parte del
// mantenimiento de un comparador real):
const ENDPOINTS = {
  mercadona: {
    // API pública de categorías/productos de Mercadona (sin auth).
    // Nota: puede requerir cookie de almacén "wsc"; los proyectos
    // open-source la obtienen de tienda.mercadona.es.
    search: 'https://tienda.mercadona.es/api/categories/'
  },
  carrefour: {
    // Search API interna protegida por Akamai: requiere cabeceras
    // de navegador y manejo de retos. Implementar con puppeteer/
    // scraper residential si se desea producción.
    search: 'https://www.carrefour.es/search-api/search/v1/products?q='
  },
  consum:   { search: 'https://www.consum.es/api/rest/model/products/search?text=' },
  dia:      { search: 'https://www.dia.es/api/v1/search?query=' },
  alcampo:  { search: 'https://www.alcampo.es/compra-online/api/search?query=' },
  lidl:     { search: null }, // sin API pública: scraping HTML
  aldi:     { search: null }, // sin API pública: scraping HTML
  eci:      { search: null }  // APIs internas con protección
};

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });

    if (url.pathname === '/_health') {
      return json({ ok: true, version: '1' });
    }

    const chainId = url.pathname.replace(/^\/+|\/+$/g, '');
    if (!ENDPOINTS[chainId]) return json({ error: 'cadena no soportada: ' + chainId }, 404);

    const ean    = (url.searchParams.get('ean') || '').trim();
    const q      = (url.searchParams.get('q') || '').trim();
    const format = (url.searchParams.get('format') || '').trim();
    const brand  = (url.searchParams.get('brand') || '').trim();
    const wh     = (url.searchParams.get('wh') || 'bcn1').trim();

    try {
      const ctx = { ean, query: q, format, brand, wh };
      if (chainId === 'mercadona') return await searchMercadona(ctx);
      if (chainId === 'consum')    return await searchConsum(ctx);
      if (chainId === 'dia')       return await searchDia(ctx);
      if (chainId === 'alcampo')   return await searchAlcampo(ctx);
      if (chainId === 'carrefour') return await searchCarrefour(ctx);
      return json({ found: false, reason: 'cadena sin API pública directa: ' + chainId });
    } catch (e) {
      return json({ found: false, error: String(e) }, 200);
    }
  }
};

function normText(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function parsePrice(val) {
  if (val == null) return NaN;
  const cleaned = typeof val === 'string' ? val.replace(/[€\s]/g, '').replace(',', '.') : val;
  const n = Number(cleaned);
  return isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : NaN;
}

function matchesProduct(title, candidateEan, unitDesc, { ean, query, format }) {
  const byEan = Boolean(ean && String(candidateEan || '') === ean);
  const terms = normText(query).split(/\s+/).filter(t => t.length >= 2);
  const normTitle = normText(title + ' ' + unitDesc);
  const byTerms = terms.length > 0 && terms.every(t => normTitle.includes(t));
  if (!byEan && !byTerms) return false;
  const compactFmt = normText(format).replace(/,/g, '.').replace(/\s+/g, '');
  if (!compactFmt || byEan) return true;
  return normTitle.replace(/,/g, '.').replace(/\s+/g, '').includes(compactFmt);
}

/* ---------- Conector Mercadona ---------- */
async function searchMercadona({ ean, query, format, brand, wh }) {
  const terms = normText(query).split(/\s+/).filter(t => t.length >= 2);
  const qs = `?lang=es&wh=${encodeURIComponent(wh || 'bcn1')}`;

  const catsRes = await fetch(ENDPOINTS.mercadona.search + qs, { headers: { 'Accept': 'application/json' } });
  if (!catsRes.ok) return json({ found: false, error: 'categories ' + catsRes.status });
  const cats = await catsRes.json();

  const leaves = [];
  (cats.results || []).forEach(c => {
    const parentName = normText(c.name || '');
    (c.categories || []).forEach(sc => {
      const subName = normText(sc.name || '');
      const children = sc.categories && sc.categories.length ? sc.categories : [sc];
      children.forEach(leaf => {
        const text = parentName + ' ' + subName + ' ' + normText(leaf.name || '');
        const score = terms.reduce((acc, t) => acc + (text.includes(t) ? 1 : 0), 0);
        leaves.push({ id: leaf.id, score });
      });
    });
  });
  leaves.sort((a, b) => b.score - a.score);

  const selected = leaves.slice(0, 30);
  for (let i = 0; i < selected.length; i += 6) {
    const batch = selected.slice(i, i + 6);
    const responses = await Promise.all(batch.map(async item => {
      try {
        const res = await fetch(`${ENDPOINTS.mercadona.search}${item.id}/${qs}`, { headers: { 'Accept': 'application/json' } });
        return res.ok ? await res.json() : null;
      } catch {
        return null;
      }
    }));

    for (const data of responses) {
      if (!data) continue;
      const products = [];
      (data.categories || []).forEach(c => (c.products || []).forEach(p => products.push(p)));
      for (const p of products) {
        const pi = p.price_instructions || {};
        const price = parsePrice(pi.unit_price);
        if (!isFinite(price)) continue;
        const unitDesc = [p.packaging || '', pi.unit_size != null ? String(pi.unit_size) : '', pi.size_format || '']
          .filter(Boolean).join(' ').trim();
        if (!matchesProduct(p.display_name || '', p.ean, unitDesc, { ean, query, format })) continue;
        return json({
          found: true,
          title: p.display_name,
          brand: brand || null,
          price,
          unit: unitDesc || p.packaging || null,
          url: p.slug ? ('https://tienda.mercadona.es/product/' + p.id + '/' + p.slug) : 'https://tienda.mercadona.es/'
        });
      }
    }
  }
  return json({ found: false });
}

/* ---------- Conector Consum ---------- */
async function searchConsum(ctx) {
  const url = 'https://tienda.consum.es/api/rest/V1.0/catalog/product?limit=20&offset=0&showRecommendations=false&q=' + encodeURIComponent(ctx.query || ctx.ean);
  const res = await fetchWithBrowserHeaders(url);
  if (!res.ok) return json({ found: false, error: 'consum ' + res.status });
  const data = await res.json();
  for (const p of (data.products || [])) {
    const pd = p.productData || {};
    const title = pd.name || pd.description || '';
    const b = (pd.brand && pd.brand.name) || ctx.brand || null;
    const unit = pd.format || '';
    const prices = (p.priceData && p.priceData.prices) || [];
    const price = prices.length ? parsePrice(prices[0].value && prices[0].value.centAmount) : NaN;
    if (!isFinite(price)) continue;
    if (!matchesProduct((b ? b + ' ' : '') + title, p.ean, unit, ctx)) continue;
    return json({ found: true, title, brand: b, price, unit: unit || null, url: pd.url || 'https://tienda.consum.es/' });
  }
  return json({ found: false });
}

/* ---------- Conector Dia ---------- */
async function searchDia(ctx) {
  const url = 'https://www.dia.es/api/v1/search-back/search/reduced?page=1&q=' + encodeURIComponent(ctx.query || ctx.ean);
  const res = await fetchWithBrowserHeaders(url);
  if (!res.ok) return json({ found: false, error: 'dia ' + res.status });
  const data = await res.json();
  for (const p of (data.search_items || data.products || [])) {
    const title = p.display_name || p.name || '';
    const price = parsePrice((p.prices && p.prices.price) || p.price);
    if (!isFinite(price)) continue;
    const unit = (p.prices && p.prices.measure_unit) || '';
    if (!matchesProduct(title, p.ean, unit, ctx)) continue;
    const rel = p.url || '';
    return json({
      found: true,
      title,
      brand: p.brand || ctx.brand || null,
      price,
      unit: unit || null,
      url: rel.startsWith('/') ? 'https://www.dia.es' + rel : (rel || 'https://www.dia.es/')
    });
  }
  return json({ found: false });
}

/* ---------- Conector Alcampo ---------- */
async function searchAlcampo(ctx) {
  const url = 'https://www.compraonline.alcampo.es/api/v5/products/search?offset=0&limit=20&term=' + encodeURIComponent(ctx.query || ctx.ean);
  const res = await fetchWithBrowserHeaders(url);
  if (!res.ok) return json({ found: false, error: 'alcampo ' + res.status });
  const data = await res.json();
  const entities = (data.entities && data.entities.product) || {};
  const products = Array.isArray(data.products) ? data.products : Object.values(entities);
  for (const p of products) {
    const title = p.name || '';
    const price = parsePrice(p.price && p.price.current ? p.price.current.amount : p.price);
    if (!isFinite(price)) continue;
    const unit = (p.size && p.size.value) || '';
    if (!matchesProduct(title, p.ean, unit, ctx)) continue;
    const pid = p.productId || p.retailerProductId || p.id || '';
    return json({
      found: true,
      title,
      brand: p.brand || ctx.brand || null,
      price,
      unit: unit || null,
      url: pid ? 'https://www.compraonline.alcampo.es/products/' + pid : 'https://www.compraonline.alcampo.es/'
    });
  }
  return json({ found: false });
}

/* ---------- Conector Carrefour ---------- */
async function searchCarrefour(ctx) {
  const url = 'https://www.carrefour.es/search-api/query/v1/search?scope=desktop&lang=es&rows=12&start=0&origin=default&query=' + encodeURIComponent(ctx.query || ctx.ean);
  const res = await fetchWithBrowserHeaders(url);
  if (!res.ok) return json({ found: false, error: 'carrefour ' + res.status });
  const data = await res.json();
  for (const p of ((data.content && data.content.docs) || [])) {
    const title = p.display_name || '';
    const price = parsePrice(p.active_price || p.app_price);
    if (!isFinite(price)) continue;
    if (!matchesProduct(title, p.ean13, '', ctx)) continue;
    const rel = p.url || '';
    return json({
      found: true,
      title,
      brand: p.brand || ctx.brand || null,
      price,
      unit: null,
      url: rel.startsWith('/') ? 'https://www.carrefour.es' + rel : (rel || 'https://www.carrefour.es/')
    });
  }
  return json({ found: false });
}

/* ---------- Utilidades ---------- */
async function fetchWithBrowserHeaders(url) {
  return fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
      'Accept': 'text/html,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'es-ES,es;q=0.9'
    }
  });
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: CORS_HEADERS });
}
