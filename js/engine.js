/* ============================================================
   CestaViva · engine.js
   Motor central: búsqueda, homologación estricta, comparativa
   por cadena, ranking de cesta y optimizador de cesta dividida.

   Reglas implementadas (pliego):
   2 · Marca concreta → se compara ESA marca exacta; si una cadena
       no la vende → "No disponible" + nota secundaria de marca
       propia (si existe equivalencia), nunca sustituyéndola.
   3 · Genérico / MDD → equivalencia estricta por cadena (misma
       cantidad, unidades, formato, peso o volumen).
   4 · Sin producto exacto → exclusión transparente del cálculo
       para esa cadena ("No disponible").
   ============================================================ */

'use strict';

const Engine = (() => {

  const MIN_SPLIT_SAVINGS = 2.0; // € mínimos para recomendar dividir la compra

  /* ---------- Búsqueda en catálogo ---------- */
  function normalize(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9ñ\s.,-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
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

  function searchCatalog(query) {
    const q = normalize(query);
    if (!q) return [];
    const digits = q.replace(/\D/g, '');

    // 1) Coincidencia exacta por EAN-13
    if (digits.length === 13 && typeof PRODUCT_BY_EAN !== 'undefined' && PRODUCT_BY_EAN[digits]) {
      return [{ product: PRODUCT_BY_EAN[digits].product, score: 1000, byEan: true, scannedChain: PRODUCT_BY_EAN[digits].chainId }];
    }

    const tokens = q.split(' ').filter(t => t.length >= 2);
    const results = [];
    PRODUCTS.forEach(p => {
      const haystack = normalize([
        p.name, p.brand || '', p.baseName || '', p.format || '', p.category || '',
        (p.keywords || []).join(' ')
      ].join(' '));
      const eanPartial = digits.length >= 8 && p.ean && p.ean.indexOf(digits) === 0;
      const allTokensMatch = matchesSmartTokens(haystack, tokens);
      if (!allTokensMatch && !eanPartial) return;

      let score = eanPartial ? 50 : 0;
      tokens.forEach(t => {
        if (hasWordPrefix(haystack, t)) score += 10;
        if (p.brand && hasWordPrefix(normalize(p.brand), t)) score += 6;
        if (hasWordPrefix(normalize(p.name), t)) score += 4;
      });
      if (allTokensMatch && score < 10) score = 10;
      if (score >= 10) results.push({ product: p, score });
    });
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, 12);
  }

  /* ---------- Precio por unidad (€/L, €/kg, €/100 g, €/lavado…) ---------- */
  function unitPriceLabel(price, unitBase) {
    if (!unitBase || !unitBase.amount) return null;
    const u = unitBase.unit.toLowerCase();
    let per, perUnit;
    if (u === 'g') {
      if (unitBase.amount >= 1000) { per = price / (unitBase.amount / 1000); perUnit = 'kg'; }
      else { per = price / unitBase.amount * 100; perUnit = '100 g'; }
    } else if (u === 'ml') {
      if (unitBase.amount >= 1000) { per = price / (unitBase.amount / 1000); perUnit = 'L'; }
      else { per = price / unitBase.amount * 100; perUnit = '100 ml'; }
    } else if (u === 'l') {
      per = price / unitBase.amount; perUnit = 'L';
    } else {
      per = price / unitBase.amount; perUnit = unitBase.unit; // lavados, rollos…
    }
    return { text: fmtEUR(per) + '/' + perUnit };
  }

  function fmtEUR(n) {
    try {
      return new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(n);
    } catch (e) { return n.toFixed(2).replace('.', ',') + ' €'; }
  }

  /* ---------- Resolución de UN producto en TODAS las cadenas ----------
     Devuelve filas por cadena: disponibles (ok) y no disponibles (na). */
  async function resolveProduct(product) {
    const checkedAt = new Date();
    const rows = [];
    const liveResults = await Promise.all(CHAINS.map(async chain => {
      let row = buildDemoRow(chain, product);
      if (PriceSource.isLiveConfigured()) {
        const live = await PriceSource.queryChainLive(chain.id, product, row && row.variant);
        if (live.status === 'ok') {
          row = {
            chainId: chain.id, status: 'ok', source: 'live', checkedAt,
            price: live.price,
            productName: live.title || row.productName,
            brand: live.brand || row.brand,
            url: live.url || null
          };
        } else if (live.status === 'na') {
          row = { chainId: chain.id, status: 'na', source: 'live', checkedAt, note: 'No disponible en la web de ' + chain.name + '.', alt: row && row.alt ? row.alt : null };
        }
        // live.status === 'error' → se mantiene la fila demo (origen marcado)
      }
      return row;
    }));
    liveResults.forEach(r => rows.push(r));

    const ok = rows.filter(r => r.status === 'ok').sort((a, b) => a.price - b.price);
    const na = rows.filter(r => r.status !== 'ok');
    const best = ok[0] || null;
    const worst = ok.length ? ok[ok.length - 1] : null;
    const savings = (best && worst && best !== worst) ? (worst.price - best.price) : 0;
    return { product, rows, ok, na, best, worst, savings, checkedAt };
  }

  /* Fila de referencia (DEMO) para una cadena */
  function buildDemoRow(chain, product) {
    if (product.adHoc) {
      return {
        chainId: chain.id, status: 'na', source: 'demo',
        note: 'Producto fuera del catálogo de referencia: requiere respuesta en vivo de ' + chain.name + '.',
        alt: null
      };
    }
    if (product.brandType === 'fabricante') {
      const price = product.prices ? product.prices[chain.id] : null;
      const alt = product.alts ? product.alts[chain.id] : null;
      if (price == null) {
        return {
          chainId: chain.id, status: 'na', source: 'demo',
          note: 'Esta cadena no comercializa ' + product.brand + ' en su web.',
          alt: alt || null
        };
      }
      return {
        chainId: chain.id, status: 'ok', source: 'demo',
        price, productName: product.brand + ' · ' + product.name, brand: product.brand,
        url: null
      };
    }
    // Genérico / MDD: equivalencia estricta por cadena
    const v = product.mdd ? product.mdd[chain.id] : null;
    if (!v) {
      const note = (product.naNotes && product.naNotes[chain.id]) ||
        ('Sin equivalente exacto de marca propia (' + product.format + ') en su web.');
      return { chainId: chain.id, status: 'na', source: 'demo', note, alt: null };
    }
    return {
      chainId: chain.id, status: 'ok', source: 'demo', variant: v,
      price: v.price, productName: v.brand + ' · ' + product.baseName, brand: v.brand,
      url: null
    };
  }

  /* ---------- Cálculo de cesta completa ---------- */
  async function computeBasket(items) {
    // items: [{ productId, qty }]
    const lines = items
      .map(it => ({ product: it.product || PRODUCT_BY_ID[it.productId], qty: Math.max(1, it.qty | 0) }))
      .filter(it => it.product);
    if (!lines.length) return null;

    // Resolver cada producto una sola vez (consulta por producto en vivo)
    const resolutions = [];
    for (const line of lines) {
      resolutions.push(await resolveProduct(line.product));
    }

    // Totales por cadena (regla 4: el artículo se EXCLUYE si no está disponible)
    const chainStats = CHAINS.map(chain => {
      const stat = { chainId: chain.id, total: 0, count: 0, missing: [], lineTotals: {} };
      resolutions.forEach((res, i) => {
        const row = res.rows.find(r => r.chainId === chain.id);
        if (row && row.status === 'ok') {
          stat.count++;
          stat.total += row.price * lines[i].qty;
          stat.lineTotals[lines[i].product.id] = { price: row.price, brand: row.brand };
        } else {
          stat.missing.push(lines[i].product);
          stat.lineTotals[lines[i].product.id] = null;
        }
      });
      return stat;
    });

    const totalUnits = lines.reduce((s, l) => s + l.qty, 0);

    // Ranking: primero por mayor cobertura (regla de equidad), luego de menor a mayor importe
    const ranking = chainStats
      .filter(s => s.count > 0)
      .sort((a, b) => (b.count - a.count) || (a.total - b.total));

    // Cobertura máxima y ganador (más barato entre las de mayor cobertura, por equidad)
    const maxCount = chainStats.reduce((m, s) => Math.max(m, s.count), 0);
    const fullCov = ranking.filter(s => s.count === maxCount && maxCount > 0);
    const winner = fullCov[0] || null;
    const expensive = fullCov.length ? fullCov[fullCov.length - 1] : null;
    const savings = (winner && expensive && winner !== expensive) ? (expensive.total - winner.total) : 0;

    const split = bestSplit(lines, chainStats, maxCount, winner);

    // Desglose ítem por ítem (matriz producto × cadena)
    const breakdown = lines.map((line, i) => ({
      product: line.product,
      qty: line.qty,
      cells: CHAINS.map(chain => {
        const row = resolutions[i].rows.find(r => r.chainId === chain.id);
        return row ? row : { chainId: chain.id, status: 'na', note: '' };
      })
    }));

    const sources = countSources(resolutions);

    return { lines, resolutions, chainStats, ranking, maxCount, totalUnits, winner, expensive, savings, split, breakdown, checkedAt: new Date(), sources };
  }

  function countSources(resolutions) {
    let live = 0, demo = 0;
    resolutions.forEach(r => r.rows.forEach(row => {
      if (row.status === 'ok') { if (row.source === 'live') live++; else demo++; }
    }));
    return { live, demo };
  }

  /* ---------- Optimizador de cesta dividida (2 tiendas) ---------- */
  function bestSplit(lines, chainStats, maxCount, singleWinner) {
    let best = null;
    for (let i = 0; i < CHAINS.length; i++) {
      for (let j = i + 1; j < CHAINS.length; j++) {
        const a = CHAINS[i], b = CHAINS[j];
        const sa = chainStats.find(s => s.chainId === a.id);
        const sb = chainStats.find(s => s.chainId === b.id);
        if (!sa || !sb) continue;
        let total = 0, coverage = 0;
        const assignment = []; // [{ productId, in: 'a'|'b', price }]
        for (const line of lines) {
          const la = sa.lineTotals[line.product.id];
          const lb = sb.lineTotals[line.product.id];
          if (!la && !lb) continue; // no disponible en ninguna de las dos
          coverage++;
          let inStore, price;
          if (la && lb) { if (la.price <= lb.price) { inStore = 'a'; price = la.price; } else { inStore = 'b'; price = lb.price; } }
          else if (la) { inStore = 'a'; price = la.price; }
          else { inStore = 'b'; price = lb.price; }
          total += price * line.qty;
          assignment.push({ productId: line.product.id, in: inStore, price });
        }
        if (coverage === 0) continue;
        const cand = { a: sa, b: sb, total, coverage, assignment };
        if (!best ||
            cand.coverage > best.coverage ||
            (cand.coverage === best.coverage && cand.total < best.total)) {
          best = cand;
        }
      }
    }
    if (!best) return null;

    const byStore = { a: [], b: [] };
    best.assignment.forEach(x => byStore[x.in].push(x));

    const usesBothStores = byStore.a.length > 0 && byStore.b.length > 0;
    const gainsCoverage = best.coverage > maxCount;
    const winnerTotal = singleWinner ? singleWinner.total : Infinity;
    const improvement = gainsCoverage ? null : Math.max(0, winnerTotal - best.total);
    const recommended = usesBothStores && (gainsCoverage || (best.coverage >= maxCount && improvement >= MIN_SPLIT_SAVINGS));

    return {
      chainA: CHAIN_BY_ID[best.a.chainId],
      chainB: CHAIN_BY_ID[best.b.chainId],
      total: best.total,
      coverage: best.coverage,
      assignment: best.assignment,
      byStore,
      usesBothStores,
      gainsCoverage,
      improvement,
      recommended,
      threshold: MIN_SPLIT_SAVINGS
    };
  }

  return {
    normalize, searchCatalog, resolveProduct, computeBasket,
    unitPriceLabel, fmtEUR, MIN_SPLIT_SAVINGS
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Engine };
}
