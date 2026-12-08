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
      // ── Conector Mercadona (ejemplo funcional de referencia) ──
      if (chainId === 'mercadona') return await searchMercadona({ ean, query: q, format, brand, wh });

      // ── Resto de cadenas ──
      // Implementa aquí un conector por cadena. Esqueleto:
      //
      //   const htmlOrJson = await fetchWithBrowserHeaders(ENDPOINTS[chainId].search + encodeURIComponent(q));
      //   const match = parseAndHomologate(htmlOrJson, { ean, q, format, brand });
      //     ↳ CRÍTICO: solo aceptar el producto si coincide la marca
      //       (o la marca propia homologada) Y el formato exacto
      //       (mismo peso/volumen/nº de unidades). Si no: { found:false }.
      //   return json(match);
      //
      return json({ found: false, reason: 'conector no implementado todavía para ' + chainId });
    } catch (e) {
      return json({ found: false, error: String(e) }, 200);
    }
  }
};

/* ---------- Conector Mercadona: búsqueda por categorías ---------- */
async function searchMercadona({ ean, query, format, brand, wh }) {
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const terms = norm(query).split(/\s+/).filter(t => t.length >= 2);
  const qs = `?lang=es&wh=${encodeURIComponent(wh || 'bcn1')}`;

  // 1) Árbol de categorías
  const catsRes = await fetch(ENDPOINTS.mercadona.search + qs, { headers: { 'Accept': 'application/json' } });
  if (!catsRes.ok) return json({ found: false, error: 'categories ' + catsRes.status });
  const cats = await catsRes.json();

  // 2) Priorizar subcategorías cuyo nombre coincida con términos de la búsqueda
  const leaves = [];
  (cats.results || []).forEach(c => {
    const parentName = norm(c.name || '');
    (c.categories || []).forEach(sc => {
      const subName = norm(sc.name || '');
      const children = sc.categories && sc.categories.length ? sc.categories : [sc];
      children.forEach(leaf => {
        const text = parentName + ' ' + subName + ' ' + norm(leaf.name || '');
        const score = terms.reduce((acc, t) => acc + (text.includes(t) ? 1 : 0), 0);
        leaves.push({ id: leaf.id, score });
      });
    });
  });
  leaves.sort((a, b) => b.score - a.score);

  // Máximo 30 subrequests en lotes de 6 para respetar el límite de Cloudflare Workers y el timeout
  const selected = leaves.slice(0, 30);
  const compactFmt = norm(format).replace(/[,]/g, '.').replace(/\s+/g, '');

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
        const title = norm(p.display_name || '');
        const byEan = Boolean(ean && String(p.ean || '') === ean);
        const byTerms = terms.length > 0 && terms.every(t => title.includes(t));
        if (!byEan && !byTerms) continue;

        const rawPrice = p.price_instructions && p.price_instructions.unit_price;
        const price = rawPrice != null ? Number(rawPrice) : NaN;
        if (!isFinite(price) || price <= 0) continue;

        // Homologación de formato usando packaging + unit_size + size_format + título
        const pi = p.price_instructions || {};
        const unitDesc = [p.packaging || '', pi.unit_size != null ? String(pi.unit_size) : '', pi.size_format || '']
          .filter(Boolean).join(' ').trim();
        const candidateFmt = norm(unitDesc + ' ' + (p.display_name || '')).replace(/[,]/g, '.').replace(/\s+/g, '');
        const fmtOK = !compactFmt || byEan || candidateFmt.includes(compactFmt);
        if (!fmtOK) continue;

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
