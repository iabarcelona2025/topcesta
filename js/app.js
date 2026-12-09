/* ============================================================
   CestaViva · app.js
   Interfaz: búsqueda, escaneo EAN-13, vista de producto (bloque A),
   cesta completa (bloque B), tema claro/oscuro, ajustes de datos.
   ============================================================ */

'use strict';

(() => {

  /* ---------- Utilidades ---------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  const fmt = n => Engine.fmtEUR(n);

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  function timeLabel(d) {
    return new Date(d).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  /* ---------- Estado ---------- */
  const LS_BASKET = 'cestaviva.basket';
  const LS_THEME = 'cestaviva.theme';

  const state = {
    basket: loadBasket(),       // [{ productId, qty }]
    lastProductResult: null,
    lastBasketResult: null
  };

  function loadBasket() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_BASKET) || '[]');
      if (Array.isArray(raw)) return raw.filter(it => it && it.productId && PRODUCT_BY_ID[it.productId]);
    } catch (e) { /* noop */ }
    return [];
  }
  function saveBasket() {
    try { localStorage.setItem(LS_BASKET, JSON.stringify(state.basket)); } catch (e) { /* noop */ }
  }

  /* ---------- Tema ---------- */
  function initTheme() {
    const saved = localStorage.getItem(LS_THEME);
    document.documentElement.dataset.theme = (saved === 'dark' || saved === 'light') ? saved : 'light';
  }
  function toggleTheme() {
    const cur = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem(LS_THEME, next);
  }

  /* ---------- Píldora de origen de datos ---------- */
  function updateDataPill() {
    const pill = $('#dataPill'), txt = $('#dataPillText');
    const s = PriceSource.getSettings();
    const hasProxy = !!(s.proxyBase && s.liveEnabled);
    const snapMeta = PriceSource.getSnapshotMeta();
    pill.classList.remove('is-live', 'is-mixed');
    if (hasProxy) {
      pill.classList.add('is-live'); txt.textContent = 'EN VIVO';
    } else if (snapMeta) {
      pill.classList.add('is-live'); txt.textContent = 'ACTUALIZADO';
    } else {
      pill.classList.add('is-live'); txt.textContent = 'CATÁLOGO';
    }

    const snapDate = snapMeta && snapMeta.updatedAt
      ? new Date(snapMeta.updatedAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })
      : null;

    if (hasProxy) {
      $('#footerSource').innerHTML = 'Precios consultados <b>en vivo vía proxy</b> con respaldo del catálogo diario.';
    } else if (snapMeta) {
      $('#footerSource').innerHTML = `Catálogo actualizado automáticamente: <b>${snapMeta.count} productos</b> · última actualización: ${esc(snapDate)} (${esc(snapMeta.chains.join(', '))}).`;
    } else {
      $('#footerSource').innerHTML = 'Catálogo de precios actualizado automáticamente cada día.';
    }
  }

  /* ---------- Navegación entre vistas ---------- */
  function showView(id) {
    ['view-home', 'view-product', 'view-basket'].forEach(v => {
      $('#' + v).hidden = (v !== id);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- Home: chips y matriz MDD ---------- */
  function renderHome() {
    const chips = $('#popularChips');
    chips.innerHTML = POPULAR.map(p =>
      `<button type="button" class="chip" data-product="${esc(p.id)}">${esc(p.label)}</button>`
    ).join('');
    $$('.chip', chips).forEach(btn => btn.addEventListener('click', () => {
      compareProduct(btn.dataset.product);
    }));

    $('#mddGrid').innerHTML = MDD_MATRIX.map(m => {
      const chain = CHAIN_BY_ID[m.chainId];
      return `<div class="mdd-chain">
        <h4><span class="chain-badge sm" style="background:${chain.color};color:${chain.textColor}">${esc(chain.initials)}</span>${esc(chain.name)}</h4>
        <ul>${m.brands.map(b => `<li><b>${esc(b[0])}</b> · ${esc(b[1])}</li>`).join('')}</ul>
      </div>`;
    }).join('');
  }

  /* ---------- Búsqueda ---------- */
  function createAdHocProduct(query, ean, extra) {
    const cleanEan = ean ? String(ean).replace(/\D/g, '') : '';
    const id = 'live-' + (cleanEan || Engine.normalize(query + ' ' + ((extra && extra.format) || '')).replace(/\s+/g, '-').slice(0, 48) || Date.now());
    const p = {
      id,
      ean: cleanEan || null,
      name: (extra && extra.name) || (cleanEan ? ('Producto EAN ' + cleanEan) : query),
      baseName: (extra && extra.baseName) || (cleanEan ? '' : query),
      brand: (extra && extra.brand) || null,
      brandType: 'fabricante',
      category: (extra && extra.category) || 'Catálogo actualizado',
      format: (extra && extra.format) || 'Formato consultado en vivo',
      minPrice: (extra && extra.minPrice) || null,
      adHoc: true
    };
    PRODUCT_BY_ID[id] = p;
    return p;
  }

  function runSearch(query) {
    const q = (query || '').trim();
    if (!q) { toast('Escribe un producto, una marca o un código EAN-13.'); return; }

    const catalogMatches = Engine.searchCatalog(q);

    // Coincidencia exacta por EAN-13 → abrir directamente sin ambigüedad
    if (catalogMatches.length === 1 && catalogMatches[0].byEan) {
      compareProduct(catalogMatches[0].product.id);
      return;
    }

    // Combinar catálogo base + catálogo diario actualizado (4.600+ productos reales)
    const combined = catalogMatches.slice();
    const seen = new Set(combined.map(m => Engine.normalize((m.product.brand || '') + ' ' + m.product.name + ' ' + (m.product.format || ''))));

    if (PriceSource.hasSnapshot()) {
      const snapMatches = PriceSource.searchSnapshot(q, 12);
      snapMatches.forEach(it => {
        const key = Engine.normalize((it.b || '') + ' ' + it.n + ' ' + (it.u || ''));
        if (seen.has(key)) return;
        seen.add(key);
        const prod = createAdHocProduct(it.n, it.e || '', {
          name: it.n,
          baseName: it.n,
          brand: it.b || null,
          format: it.u || 'Unidad',
          minPrice: it._minPrice || it.p,
          chains: it._chains || [it.c]
        });
        combined.push({ product: prod, score: it._score || 20 });
      });
    }

    if (combined.length === 0) {
      const s = PriceSource.getSettings();
      if (s.proxyBase && s.liveEnabled) {
        const digits = q.replace(/\D/g, '');
        const adHoc = createAdHocProduct(q, digits.length === 13 ? digits : '');
        compareProduct(adHoc);
        return;
      }
      showView('view-product');
      $('#productResult').innerHTML = `
        <div class="empty-basket">
          <div class="big">🔍</div>
          <h3>Sin resultados para «${esc(q)}»</h3>
          <p>No hemos encontrado coincidencias exactas en el catálogo actual.<br>
          Prueba con otro término más general o escanea el código de barras EAN-13.</p>
        </div>`;
      return;
    }

    // Solo abrir directo si hay una única opción; si hay varias, el usuario elige
    if (combined.length === 1) {
      compareProduct(combined[0].product.id);
      return;
    }
    renderPicker(q, combined.slice(0, 12));
  }

  function renderPicker(query, matches) {
    showView('view-product');
    const alreadySaved = Account.isSearchSaved(query);
    $('#productResult').innerHTML = `
      <div class="picker-head-row">
        <div class="section-title" style="margin:0">Hemos encontrado ${matches.length} opciones para «${esc(query)}» · elige el producto exacto</div>
        <button type="button" class="btn btn-ghost btn-sm btn-fav ${alreadySaved ? 'is-active' : ''}" id="saveSearchBtn">
          ${alreadySaved ? '★ Búsqueda guardada' : '🔖 Guardar búsqueda'}
        </button>
      </div>
      <div class="picker-grid" style="margin-top:14px">
        ${matches.map(m => {
          const p = m.product;
          const tag = p.adHoc
            ? '<span class="tag tag-fab">Precio actualizado</span>'
            : (p.brandType === 'fabricante'
              ? '<span class="tag tag-fab">Marca de fabricante</span>'
              : '<span class="tag tag-mdd">Genérico · marca blanca</span>');
          const sub = p.adHoc
            ? `${p.brand ? esc(p.brand) + ' · ' : ''}${esc(p.format)}${p.minPrice ? ' · desde ' + fmt(p.minPrice) : ''}`
            : (p.brandType === 'fabricante'
              ? `${esc(p.brand)} · ${esc(p.format)}`
              : `Equivalente de marca propia por cadena · ${esc(p.format)}`);
          return `<button type="button" class="picker-card" data-product="${esc(p.id)}">
            <div class="pc-main">
              <div class="pc-title">${esc(p.name)}</div>
              <div class="pc-sub">${sub}</div>
              <div class="pc-hint">${tag} ${esc(p.category)}${p.ean ? ' · EAN ' + esc(p.ean) : ''}</div>
            </div>
          </button>`;
        }).join('')}
      </div>
      <p class="checked-line">💡 Tu búsqueda coincide con varias variantes o formatos. Selecciona la opción exacta que quieres comparar entre supermercados.</p>`;
    $$('.picker-card').forEach(btn => btn.addEventListener('click', () => {
      compareProduct(btn.dataset.product);
    }));
    $('#saveSearchBtn').addEventListener('click', () => {
      handleSaveSearch(query, () => renderPicker(query, matches));
    });
  }

  /* ---------- VISTA A · Comparativa de producto único ---------- */
  let compareSeq = 0;

  async function compareProduct(productOrId) {
    const product = typeof productOrId === 'string' ? PRODUCT_BY_ID[productOrId] : productOrId;
    if (!product) return;
    const reqId = ++compareSeq;
    showView('view-product');
    const box = $('#productResult');

    const extraChains = Math.max(0, CHAINS.length - 4);
    const chainList = CHAINS.map(c => c.name).slice(0, 4).join(', ') + (extraChains ? ' y ' + extraChains + ' cadenas más' : '');
    const isLive = PriceSource.isLiveConfigured();
    box.innerHTML = `
      <div class="loading">
        <div class="spinner" aria-hidden="true"></div>
        <div><b>Consultando precios de ${esc(product.brand || product.baseName || product.name)}…</b></div>
        <div class="scan-note">Comparando en ${esc(chainList)} · homologación estricta de formato</div>
      </div>`;

    if (!isLive) {
      await new Promise(r => setTimeout(r, 100));
    }

    const res = await Engine.resolveProduct(product);
    if (reqId !== compareSeq) return; // descartar respuesta obsoleta
    state.lastProductResult = { sources: { live: res.ok.filter(r => r.source === 'live').length, demo: res.ok.filter(r => r.source === 'demo').length } };
    updateDataPill();
    renderProductResult(res);
  }

  function renderProductResult(res) {
    const p = res.product;
    const box = $('#productResult');
    const isFab = p.brandType === 'fabricante';

    const head = `
      <div class="product-head">
        <div class="ph-main">
          <div class="ph-eyebrow">
            ${p.adHoc
              ? '<span class="tag tag-fab">Catálogo actualizado · búsqueda directa</span>'
              : (isFab
                ? '<span class="tag tag-fab">Marca de fabricante · comparativa de marca exacta</span>'
                : '<span class="tag tag-mdd">Genérico · marca blanca homologada por cadena</span>')}
            <span class="tag" style="background:var(--neutral-soft);color:var(--text-2)">${esc(p.category)}</span>
          </div>
          <h2>${esc(p.name)}</h2>
          ${p.adHoc
            ? `<p class="ph-brand">Precio obtenido del catálogo actualizado</p>`
            : (isFab
              ? `<p class="ph-brand">Marca buscada: <b>${esc(p.brand)}</b></p>`
              : `<p class="ph-brand">Se compara la <b>marca propia equivalente</b> de cada cadena</p>`)}
          <div class="ph-meta">
            <span>📦 ${esc(p.format)}</span>
            ${p.ean ? `<span>EAN-13 ${esc(p.ean)}</span>` : '<span>Un EAN por cadena (marca propia)</span>'}
          </div>
        </div>
        <div class="ph-actions" style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-ghost btn-fav ${Account.isFavorite(p.id) ? 'is-active' : ''}" id="toggleFavoriteBtn" title="Guardar en tus productos favoritos">
            ${Account.isFavorite(p.id) ? '★ Favorito' : '☆ Guardar favorito'}
          </button>
          <button class="btn btn-primary" id="addCurrentProduct">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
            Añadir a la cesta
          </button>
        </div>
      </div>`;

    let savingsHtml;
    if (!res.best) {
      savingsHtml = `<div class="notice">Ninguna cadena del catálogo comercializa este producto con homologación estricta.</div>`;
    } else if (res.ok.length === 1) {
      savingsHtml = `
      <div class="savings-callout">
        <span class="big">${fmt(res.best.price)}</span>
        <p>Solo <b>${esc(CHAIN_BY_ID[res.best.chainId].name)}</b> comercializa ${isFab ? 'esta marca exacta' : 'un equivalente exacto'} (1 de ${CHAINS.length} cadenas).</p>
      </div>`;
    } else {
      savingsHtml = `
      <div class="savings-callout">
        <span class="big">−${fmt(res.savings)}</span>
        <p>Ahorras comprando en <b>${esc(CHAIN_BY_ID[res.best.chainId].name)}</b> frente a
        ${esc(CHAIN_BY_ID[res.worst.chainId].name)}, el más caro (${fmt(res.worst.price)} vs ${fmt(res.best.price)}) ·
        ${res.ok.length} de ${CHAINS.length} cadenas comercializan ${isFab ? 'esta marca exacta' : 'un equivalente exacto'}.</p>
      </div>`;
    }

    const maxPrice = res.ok.length ? res.ok[res.ok.length - 1].price : 1;
    const rows = res.ok.map((r, i) => {
      const chain = CHAIN_BY_ID[r.chainId];
      const unit = Engine.unitPriceLabel(r.price, p.unitBase);
      const barPct = Math.max(8, Math.round(r.price / maxPrice * 100));
      const flag = i === 0 ? '<span class="pr-flag best">MEJOR PRECIO</span>'
        : (r === res.worst ? '<span class="pr-flag worst">MÁS CARO</span>' : '');
      const isLiveRow = r.source === 'live';
      return `
      <div class="price-row ${i === 0 ? 'is-best' : ''} ${isLiveRow ? '' : 'is-stale'}">
        <div class="pr-rank">${i + 1}</div>
        <div class="pr-main">
          <div class="pr-chain">
            <span class="chain-badge sm" style="background:${chain.color};color:${chain.textColor}">${esc(chain.initials)}</span>
            ${esc(chain.name)} ${flag}
          </div>
          <div class="pr-product">${esc(r.productName)} · ${esc(p.format)}</div>
          <div class="price-bar" aria-hidden="true"><i style="width:${barPct}%"></i></div>
        </div>
        <div class="pr-price">
          <span class="amount">${fmt(r.price)}</span>
          ${unit ? `<span class="unit">${esc(unit.text)}</span>` : ''}
        </div>
        <div class="src ${isLiveRow ? 'is-live' : 'is-stale'}">
          <span class="src-dot ${isLiveRow ? 'live' : 'demo'}" title="${isLiveRow ? 'Precio actualizado desde la cadena' : 'Precio no actualizado'}"></span>
          <span class="src-label">${isLiveRow ? 'Actualizado' : 'No actualizado'}</span>
        </div>
      </div>`;
    }).join('');

    const naRows = res.na.map(r => {
      const chain = CHAIN_BY_ID[r.chainId];
      let alt = '';
      if (r.alt) {
        const comparable = !!r.alt.comparable;
        alt = `<div class="alt-note ${comparable ? '' : 'alt-warn'}">
          <b>Nota de marca propia (informativa, no entra en el cálculo):</b><br>
          ${esc(r.alt.brand)} · ${esc(r.alt.name)} · ${esc(r.alt.format)} — <span class="alt-price">${fmt(r.alt.price)}</span>
          ${comparable ? '· equivalencia exacta de formato ✔' : '· ' + esc(r.alt.note || 'formato distinto, NO homologable')}
        </div>`;
      }
      return `
      <div class="na-row">
        <div class="pr-rank">—</div>
        <div>
          <div class="pr-chain">
            <span class="chain-badge sm" style="background:${chain.color};color:${chain.textColor}">${esc(chain.initials)}</span>
            ${esc(chain.name)} <span class="na-badge">NO DISPONIBLE</span>
          </div>
          <p class="na-note">${esc(r.note)}</p>
          ${alt}
        </div>
      </div>`;
    }).join('');

    const liveCount = res.ok.filter(r => r.source === 'live').length;

    box.innerHTML = `
      ${head}
      ${savingsHtml}
      <div class="section-title">Comparativa de ${isFab ? 'marca exacta' : 'marca blanca homologada'} · de más barato a más caro</div>
      <div class="price-list">${rows || '<div class="notice">Sin precios disponibles.</div>'}</div>
      ${res.na.length ? `
        <div class="section-title">Cadenas donde este producto exacto no está disponible</div>
        <div class="na-list">${naRows}</div>` : ''}
      <div class="checked-line">
        <span>🕒 Precios verificados a las <b>${timeLabel(res.checkedAt)}</b></span>
        <span>·</span>
        <span>${liveCount > 0 ? liveCount + ' de ' + res.ok.length + ' precios actualizados' : 'Precios del catálogo'}</span>
        <button class="btn btn-ghost btn-sm" id="refreshProduct">↻ Volver a consultar</button>
      </div>`;

    $('#toggleFavoriteBtn').addEventListener('click', () => {
      handleToggleFavorite(p, () => renderProductResult(res));
    });
    $('#addCurrentProduct').addEventListener('click', () => {
      addToBasket(p.id);
      toast('Añadido a la cesta: ' + (p.brand ? p.brand + ' · ' : '') + p.name);
    });
    $('#refreshProduct').addEventListener('click', () => compareProduct(p.id));
  }

  /* ---------- Cesta ---------- */
  function basketUnits() {
    return state.basket.reduce((s, it) => s + it.qty, 0);
  }

  function addToBasket(productId) {
    const found = state.basket.find(it => it.productId === productId);
    if (found) found.qty++;
    else state.basket.push({ productId, qty: 1 });
    state.lastBasketResult = null;
    saveBasket();
    renderBasketBadge();
    if (!$('#view-basket').hidden) renderBasketView();
  }

  function setQty(productId, qty) {
    const it = state.basket.find(i => i.productId === productId);
    if (!it) return;
    it.qty = Math.max(1, Math.min(99, qty | 0 || 1));
    state.lastBasketResult = null;
    saveBasket(); renderBasketBadge();
    if (!$('#view-basket').hidden) renderBasketView();
  }

  function removeItem(productId) {
    state.basket = state.basket.filter(i => i.productId !== productId);
    state.lastBasketResult = null;
    saveBasket(); renderBasketBadge(); renderBasketView();
  }

  function renderBasketBadge() {
    const n = basketUnits();
    const el = $('#basketCount');
    el.textContent = n;
    el.classList.toggle('is-visible', n > 0);
  }

  function renderBasketView() {
    showView('view-basket');
    const box = $('#basketView');

    if (!state.basket.length) {
      box.innerHTML = `
        <div class="empty-basket" style="margin-top:24px">
          <div class="big">🧺</div>
          <h3>Tu cesta está vacía</h3>
          <p>Busca productos con su marca exacta (p. ej. «Oreo 220 g», «Central Lechera Asturiana»)<br>
          o genéricos de marca blanca («leche marca blanca») y añádelos aquí para comparar la cesta completa.</p>
          <button class="btn btn-primary" id="goSearchEmpty">Buscar productos</button>
        </div>`;
      $('#goSearchEmpty').addEventListener('click', () => { showView('view-home'); $('#searchInput').focus(); });
      return;
    }

    const items = state.basket.map(it => {
      const p = PRODUCT_BY_ID[it.productId];
      return `
      <div class="basket-item">
        <div class="bi-main">
          <div class="bi-title">${esc(p.name)}</div>
          <div class="bi-sub">${p.brandType === 'fabricante' ? (p.brand ? esc(p.brand) + ' · ' : '') : 'Marca blanca homologada · '}${esc(p.format)} · ${esc(p.category)}</div>
        </div>
        <div class="bi-controls">
          <div class="qty">
            <button data-dec="${esc(p.id)}" aria-label="Quitar una unidad">−</button>
            <span>${it.qty}</span>
            <button data-inc="${esc(p.id)}" aria-label="Añadir una unidad">+</button>
          </div>
          <button class="btn btn-danger btn-sm" data-del="${esc(p.id)}">Quitar</button>
        </div>
      </div>`;
    }).join('');

    box.innerHTML = `
      <div class="basket-toolbar">
        <h2>Tu cesta · ${state.basket.length} producto${state.basket.length !== 1 ? 's' : ''} (${basketUnits()} uds.)</h2>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-ghost" id="clearBasket">Vaciar</button>
          <button class="btn btn-primary" id="compareBasket">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
            Comparar cesta completa
          </button>
        </div>
      </div>
      <div class="basket-items">${items}</div>
      <div id="basketResult"></div>`;

    $$('[data-inc]', box).forEach(b => b.addEventListener('click', () => setQty(b.dataset.inc, (state.basket.find(i => i.productId === b.dataset.inc) || {}).qty + 1)));
    $$('[data-dec]', box).forEach(b => b.addEventListener('click', () => setQty(b.dataset.dec, (state.basket.find(i => i.productId === b.dataset.dec) || {}).qty - 1)));
    $$('[data-del]', box).forEach(b => b.addEventListener('click', () => removeItem(b.dataset.del)));
    $('#clearBasket').addEventListener('click', () => {
      state.basket = [];
      state.lastBasketResult = null;
      saveBasket(); renderBasketBadge(); renderBasketView();
      toast('Cesta vaciada.');
    });
    $('#compareBasket').addEventListener('click', compareBasket);

    if (state.lastBasketResult) renderBasketResult(state.lastBasketResult);
  }

  async function compareBasket() {
    if (!state.basket.length) { toast('Añade primero productos a la cesta.'); return; }
    const box = $('#basketResult');
    const isLive = PriceSource.isLiveConfigured();
    box.innerHTML = `
      <div class="loading">
        <div class="spinner" aria-hidden="true"></div>
        <div><b>Calculando comparativa de la cesta completa…</b></div>
        <div class="scan-note">Comparando ${state.basket.length} productos en ${CHAINS.length} cadenas con homologación estricta</div>
      </div>`;
    if (!isLive) {
      await new Promise(r => setTimeout(r, 150));
    }

    const res = await Engine.computeBasket(state.basket);
    state.lastBasketResult = res;
    state.lastProductResult = null;
    updateDataPill();
    renderBasketResult(res);
  }

  /* ---------- VISTA B · Resultado de cesta completa ---------- */
  function renderBasketResult(res) {
    const box = $('#basketResult');
    if (!res) { box.innerHTML = ''; return; }

    const winner = res.winner;
    const winnerChain = winner ? CHAIN_BY_ID[winner.chainId] : null;
    const expensiveChain = res.expensive ? CHAIN_BY_ID[res.expensive.chainId] : null;
    const nProducts = res.lines.length;
    const fullCoverage = winner && winner.count === nProducts;
    const qtyById = {};
    res.lines.forEach(l => { qtyById[l.product.id] = l.qty; });

    if (!winner || !winnerChain) {
      box.innerHTML = `
        <div class="notice" style="margin-top:16px">
          Ninguna cadena tiene disponibles los productos de tu cesta con homologación estricta.
          Revisa los artículos o comprueba la conexión del proxy en ⚙️.
        </div>`;
      return;
    }

    /* Resumen */
    const summary = `
      <div class="section-title">Resumen de compra</div>
      <div class="summary-grid">
        <div class="summary-card">
          <h3>Supermercado ganador</h3>
          <div class="summary-winner">
            <span class="chain-badge" style="background:${winnerChain.color};color:${winnerChain.textColor}">${esc(winnerChain.initials)}</span>
            <span class="name">${esc(winnerChain.name)}</span>
          </div>
          <div class="summary-total">${fmt(winner.total)}</div>
          <p class="summary-sub">
            Total de la cesta con ${winner.count} de ${nProducts} productos comparados
            (${res.totalUnits} uds.).${fullCoverage ? ' ✅ Cobertura completa.' : ' ⚠️ Ninguna cadena cubre todos los artículos.'}
          </p>
        </div>
        <div class="summary-card secondary">
          <div class="kpi"><span class="k">Cesta más cara</span>
            <span class="v bad">${res.expensive && expensiveChain ? fmt(res.expensive.total) + ' · ' + esc(expensiveChain.name) : '—'}</span></div>
          <div class="kpi"><span class="k">Ahorro comprando en el ganador</span>
            <span class="v good">${res.savings > 0 ? '−' + fmt(res.savings) : '—'}</span></div>
          <div class="kpi"><span class="k">Ahorro medio por producto</span>
            <span class="v">${res.savings > 0 ? '−' + fmt(res.savings / Math.max(1, winner.count)) : '—'}</span></div>
          <div class="kpi"><span class="k">Precios en vivo usados</span>
            <span class="v">${res.sources.live} / ${res.sources.live + res.sources.demo}</span></div>
        </div>
      </div>`;

    /* Ranking */
    const ranking = `
      <div class="section-title">Ranking de supermercados · por cobertura y menor importe</div>
      <div class="rank-table">
        ${res.ranking.map((s, i) => {
          const chain = CHAIN_BY_ID[s.chainId];
          const isWinner = winner && s.chainId === winner.chainId;
          const partial = s.count < nProducts;
          return `
          <div class="rank-row ${isWinner ? 'is-winner' : ''}">
            <div class="rank-pos ${isWinner ? 'medal' : ''}">${isWinner ? '🥇' : i + 1}</div>
            <div class="pr-main">
              <div class="pr-chain">
                <span class="chain-badge sm" style="background:${chain.color};color:${chain.textColor}">${esc(chain.initials)}</span>
                ${esc(chain.name)}
                ${isWinner ? '<span class="pr-flag best">GANADOR</span>' : ''}
              </div>
              <div class="pr-product">${s.count} de ${nProducts} productos comparados${partial ? ' · excluye: ' + esc(s.missing.map(m => m.brand ? m.brand : m.name).join(', ')) : ''}</div>
            </div>
            <div>
              <div class="rank-total">${fmt(s.total)}</div>
              <div class="rank-count ${partial ? 'partial' : ''}">${partial ? '⚠️ cesta incompleta aquí' : 'cesta completa'}</div>
            </div>
          </div>`;
        }).join('')}
      </div>
      <p class="checked-line">Regla de equidad: el ganador se elige entre las cadenas con mayor número de artículos disponibles. Las cadenas con artículos excluidos («No disponible») se señalan con ⚠️ y su total solo incluye los productos que sí comercializan.</p>`;

    /* Cesta dividida */
    const sp = res.split;
    let splitHtml = '';
    if (sp && sp.usesBothStores) {
      const itemsA = sp.byStore.a.map(x => {
        const p = PRODUCT_BY_ID[x.productId];
        return `<li><b>${esc(p.brand || p.baseName || p.name)}</b> · ${esc(p.name)} <span class="p">${fmt(x.price)}</span></li>`;
      }).join('');
      const itemsB = sp.byStore.b.map(x => {
        const p = PRODUCT_BY_ID[x.productId];
        return `<li><b>${esc(p.brand || p.baseName || p.name)}</b> · ${esc(p.name)} <span class="p">${fmt(x.price)}</span></li>`;
      }).join('');
      const subA = sp.byStore.a.reduce((s, x) => s + x.price * (qtyById[x.productId] || 1), 0);
      const subB = sp.byStore.b.reduce((s, x) => s + x.price * (qtyById[x.productId] || 1), 0);
      const worthIt = sp.recommended;
      let verdictHtml;
      if (sp.gainsCoverage) {
        verdictHtml = `Comprando en <b>${esc(sp.chainA.name)}</b> y <b>${esc(sp.chainB.name)}</b> cubres <b>${sp.coverage} de ${nProducts}</b> productos (frente a ${winner.count} en ${esc(winnerChain.name)}) por un total de <b>${fmt(sp.total)}</b>.`;
      } else if (worthIt) {
        verdictHtml = `Comprando en <b>${esc(sp.chainA.name)}</b> y <b>${esc(sp.chainB.name)}</b> pagas <b>${fmt(sp.total)}</b>: <b>${fmt(sp.improvement)}</b> menos que hacerlo todo en ${esc(winnerChain.name)}.`;
      } else {
        verdictHtml = `La mejor combinación de 2 tiendas (${esc(sp.chainA.name)} + ${esc(sp.chainB.name)}) cuesta ${fmt(sp.total)}, solo ${fmt(Math.max(0, sp.improvement || 0))} menos que el ganador único: el desplazamiento extra probablemente no compensa (umbral configurado: ${fmt(sp.threshold)}).`;
      }
      splitHtml = `
      <div class="section-title">Estrategia de cesta dividida · ahorro inteligente</div>
      <div class="split-card">
        <h3>${worthIt ? (sp.gainsCoverage ? '✔ Dividir en 2 tiendas aumenta tu cobertura' : '✔ Te compensa dividir la compra en 2 tiendas') : '✖ Dividir la compra no compensa'}</h3>
        <div class="verdict">${verdictHtml}</div>
        <div class="split-cols">
          <div class="split-col">
            <h4><span class="chain-badge sm" style="background:${sp.chainA.color};color:${sp.chainA.textColor}">${esc(sp.chainA.initials)}</span>${esc(sp.chainA.name)}</h4>
            <div class="st">${sp.byStore.a.length} producto${sp.byStore.a.length !== 1 ? 's' : ''} · subtotal <b>${fmt(subA)}</b></div>
            <ul>${itemsA}</ul>
          </div>
          <div class="split-col">
            <h4><span class="chain-badge sm" style="background:${sp.chainB.color};color:${sp.chainB.textColor}">${esc(sp.chainB.initials)}</span>${esc(sp.chainB.name)}</h4>
            <div class="st">${sp.byStore.b.length} producto${sp.byStore.b.length !== 1 ? 's' : ''} · subtotal <b>${fmt(subB)}</b></div>
            <ul>${itemsB}</ul>
          </div>
        </div>
        <div class="split-total">
          <span>Total cesta dividida: <b>${fmt(sp.total)}</b> · ${sp.gainsCoverage
            ? `Cobertura: <b style="color:var(--good)">${sp.coverage}/${nProducts} productos</b>`
            : `Ahorro frente al ganador único: <b style="color:var(--good)">${sp.improvement > 0 ? '−' + fmt(sp.improvement) : '—'}</b>`}</span>
          <button class="btn btn-ghost btn-sm" id="recalcSplit">↻ Recalcular con precios actuales</button>
        </div>
        <p class="split-note">La sugerencia de dividir la compra solo se recomienda si mejora la cobertura o si el ahorro supera ${fmt(sp.threshold)}: por debajo de ese umbral, el coste y el tiempo del segundo desplazamiento suelen superar el beneficio.</p>
      </div>`;
    }

    /* Desglose ítem a ítem */
    const breakdown = `
      <div class="section-title">Desglose detallado artículo por artículo</div>
      <div class="matrix-wrap">
        <table class="matrix">
          <thead>
            <tr>
              <th>Producto</th>
              ${CHAINS.map(c => `<th title="${esc(c.name)}">${esc(c.name)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${res.breakdown.map(row => {
              const bestPrice = Math.min(...row.cells.filter(c => c.status === 'ok').map(c => c.price));
              return `<tr>
                <td class="mp">${esc(row.product.brand ? row.product.brand + ' · ' : '')}${esc(row.product.name)}
                  <span class="sub">${esc(row.product.format)} × ${row.qty}</span></td>
                ${row.cells.map(c => {
                  if (c.status === 'ok') {
                    const isBest = Math.abs(c.price - bestPrice) < 1e-9;
                    const staleTag = c.source !== 'live' ? '<span class="stale-tag">No actualizado</span>' : '';
                    return `<td class="ok ${isBest ? 'best' : ''}">${fmt(c.price)}<span class="brandline">${esc(c.brand)}</span>${staleTag}</td>`;
                  }
                  return `<td class="na" title="${esc(c.note || 'No disponible')}">No disp.</td>`;
                }).join('')}
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot>
            <tr>
              <td>Total comparado</td>
              ${CHAINS.map(c => {
                const s = res.chainStats.find(x => x.chainId === c.id);
                return `<td class="${s && s.count ? '' : 'na'}">${s && s.count ? fmt(s.total) + '<span class="brandline" style="font-weight:500">' + s.count + '/' + nProducts + '</span>' : '—'}</td>`;
              }).join('')}
            </tr>
          </tfoot>
        </table>
      </div>
      <p class="checked-line">
        <span>🕒 Cesta verificada a las <b>${timeLabel(res.checkedAt)}</b> · ${res.sources.live} precios en vivo, ${res.sources.demo} de referencia</span>
        <span>·</span>
        <span>Celdas verdes = mejor precio homologado de cada artículo. «No disp.» = esa cadena no comercializa el producto exacto (se excluye de su total).</span>
      </p>`;

    box.innerHTML = summary + ranking + splitHtml + breakdown;
    const recalc = $('#recalcSplit');
    if (recalc) recalc.addEventListener('click', compareBasket);
  }

  /* ---------- Cuenta, Favoritos y Búsquedas Recurrentes ---------- */
  let pendingAuthAction = null;

  function updateAccountUI() {
    const btn = $('#accountBtn');
    const lbl = $('#accountBtnLabel');
    const user = Account.getUser();
    if (user && user.email) {
      const shortName = user.email.split('@')[0].slice(0, 14);
      btn.classList.add('is-logged');
      lbl.textContent = shortName;
      btn.title = 'Cuenta conectada: ' + user.email;
    } else {
      btn.classList.remove('is-logged');
      lbl.textContent = 'Entrar';
      btn.title = 'Iniciar sesión con email para guardar favoritos y búsquedas';
    }
    renderUserSaved();
  }

  function renderUserSaved() {
    const sec = $('#userSavedSection');
    if (!sec) return;
    const user = Account.getUser();
    if (!user) {
      sec.hidden = true;
      sec.innerHTML = '';
      return;
    }
    const searches = Account.getSavedSearches();
    const favs = Account.getFavorites();
    const lastSaved = user.lastSavedAt
      ? new Date(user.lastSavedAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })
      : 'ahora';

    const searchHtml = searches.length
      ? `<div class="saved-chips">${searches.map(s => `
          <span class="saved-chip">
            <button type="button" class="saved-chip-go" data-run-search="${esc(s.query)}">🔍 ${esc(s.query)}</button>
            <button type="button" class="saved-chip-del" data-del-search="${esc(s.query)}" aria-label="Eliminar búsqueda">✕</button>
          </span>`).join('')}</div>`
      : `<p class="saved-meta" style="margin:0">Aún no tienes búsquedas guardadas. Busca cualquier producto y pulsa <b>«Guardar búsqueda»</b>.</p>`;

    const favHtml = favs.length
      ? `<div class="fav-grid">${favs.map(f => `
          <div class="fav-card">
            <button type="button" class="fav-card-main" data-open-fav="${esc(f.id)}">
              <div class="fav-card-title">★ ${esc(f.name)}</div>
              <div class="fav-card-sub">${f.brand ? esc(f.brand) + ' · ' : ''}${esc(f.format)}</div>
            </button>
            <button type="button" class="saved-chip-del" data-del-fav="${esc(f.id)}" aria-label="Quitar favorito">✕</button>
          </div>`).join('')}</div>`
      : `<p class="saved-meta" style="margin:0">Todavía no has marcado productos favoritos. Entra en un producto y pulsa <b>«Guardar favorito»</b>.</p>`;

    sec.hidden = false;
    sec.innerHTML = `
      <div class="saved-head">
        <div>
          <h3>👤 ${esc(user.email)}</h3>
          <div class="saved-meta">Guardado (${user.mode === 'supabase' ? 'nube Supabase' : 'perfil local'}) · última vez: ${esc(lastSaved)}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-ghost btn-sm" id="quickSaveBtn">💾 Guardar ahora</button>
          <button type="button" class="btn btn-ghost btn-sm" id="openAccountFromHome">Mi cuenta</button>
        </div>
      </div>
      <div class="saved-block">
        <div class="saved-block-title">🔖 Mis búsquedas recurrentes (${searches.length})</div>
        ${searchHtml}
      </div>
      <div class="saved-block">
        <div class="saved-block-title">★ Mis productos favoritos (${favs.length})</div>
        ${favHtml}
      </div>`;

    $$('[data-run-search]', sec).forEach(b => b.addEventListener('click', () => {
      $('#searchInput').value = b.dataset.runSearch;
      runSearch(b.dataset.runSearch);
    }));
    $$('[data-del-search]', sec).forEach(b => b.addEventListener('click', () => {
      Account.removeSearch(b.dataset.delSearch);
      renderUserSaved();
      toast('Búsqueda eliminada.');
    }));
    $$('[data-open-fav]', sec).forEach(b => b.addEventListener('click', () => {
      const fav = favs.find(f => f.id === b.dataset.openFav);
      if (!fav) return;
      if (!PRODUCT_BY_ID[fav.id]) PRODUCT_BY_ID[fav.id] = Object.assign({}, fav);
      compareProduct(PRODUCT_BY_ID[fav.id]);
    }));
    $$('[data-del-fav]', sec).forEach(b => b.addEventListener('click', () => {
      const fav = favs.find(f => f.id === b.dataset.delFav);
      if (fav) Account.toggleFavorite(fav);
      renderUserSaved();
      toast('Eliminado de favoritos.');
    }));
    $('#quickSaveBtn').addEventListener('click', async () => {
      const r = await Account.saveNow();
      renderUserSaved();
      toast(r.message);
    });
    $('#openAccountFromHome').addEventListener('click', () => openAuthModal('login'));
  }

  function handleSaveSearch(query, onDone) {
    if (!Account.isLoggedIn()) {
      pendingAuthAction = () => {
        Account.saveSearch(query);
        updateAccountUI();
        toast('Búsqueda guardada: «' + query + '»');
        if (onDone) onDone();
      };
      openAuthModal('login', 'Inicia sesión con tu email para guardar «' + query + '» en tus búsquedas recurrentes.');
      return;
    }
    if (Account.isSearchSaved(query)) {
      Account.removeSearch(query);
      toast('Búsqueda quitada de guardadas.');
    } else {
      Account.saveSearch(query);
      toast('Búsqueda guardada: «' + query + '»');
    }
    updateAccountUI();
    if (onDone) onDone();
  }

  function handleToggleFavorite(product, onDone) {
    if (!Account.isLoggedIn()) {
      pendingAuthAction = () => {
        Account.toggleFavorite(product);
        updateAccountUI();
        toast('Guardado en favoritos: ' + product.name);
        if (onDone) onDone();
      };
      openAuthModal('login', 'Inicia sesión con tu email para guardar «' + product.name + '» en tus favoritos.');
      return;
    }
    const r = Account.toggleFavorite(product);
    if (r.ok) {
      toast(r.added ? 'Añadido a favoritos: ' + product.name : 'Quitado de favoritos: ' + product.name);
      updateAccountUI();
      if (onDone) onDone();
    }
  }

  function openAuthModal(defaultTab, noticeText) {
    const body = $('#authModalBody');
    const title = $('#authTitle');
    const user = Account.getUser();

    if (user) {
      const favs = Account.getFavorites();
      const searches = Account.getSavedSearches();
      title.textContent = 'Tu cuenta';
      body.innerHTML = `
        <div class="auth-profile-box">
          <div class="auth-profile-email">👤 ${esc(user.email)}</div>
          <div class="auth-profile-stats">
            ★ ${favs.length} producto${favs.length !== 1 ? 's' : ''} favorito${favs.length !== 1 ? 's' : ''} ·
            🔖 ${searches.length} búsqueda${searches.length !== 1 ? 's' : ''} recurrente${searches.length !== 1 ? 's' : ''}
          </div>
          <div class="auth-profile-stats">
            Modo de guardado: <b>${user.mode === 'supabase' ? 'Nube (Supabase)' : 'Local por email en este navegador'}</b>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" id="authSaveNowBtn">💾 Guardar ahora</button>
          <button type="button" class="btn btn-danger" id="authSignOutBtn">Cerrar sesión</button>
        </div>
        <p class="field-msg" id="authMsg" role="status"></p>`;

      $('#authSaveNowBtn').addEventListener('click', async () => {
        const r = await Account.saveNow();
        const m = $('#authMsg');
        m.textContent = r.message;
        m.className = 'field-msg ' + (r.ok ? 'ok' : 'err');
        updateAccountUI();
      });
      $('#authSignOutBtn').addEventListener('click', () => {
        Account.signOut();
        closeModal('authModal');
        updateAccountUI();
        toast('Sesión cerrada.');
      });
      openModal('authModal');
      return;
    }

    let mode = defaultTab === 'signup' ? 'signup' : 'login';
    function renderAuthForm() {
      title.textContent = mode === 'login' ? 'Iniciar sesión con email' : 'Crear cuenta con email';
      body.innerHTML = `
        ${noticeText ? `<p style="margin-top:0;color:var(--accent);font-weight:600">${esc(noticeText)}</p>` : '<p style="margin-top:0">Guarda tus <b>búsquedas recurrentes</b> y tus <b>productos favoritos</b> asociados a tu email.</p>'}
        <div class="auth-tabs">
          <button type="button" class="auth-tab ${mode === 'login' ? 'is-active' : ''}" data-auth-tab="login">Iniciar sesión</button>
          <button type="button" class="auth-tab ${mode === 'signup' ? 'is-active' : ''}" data-auth-tab="signup">Crear cuenta</button>
        </div>
        <form id="authForm">
          <label class="field">
            <span>Email</span>
            <input type="email" id="authEmail" required placeholder="tu@email.com" autocomplete="email">
          </label>
          <label class="field">
            <span>Contraseña (mínimo 6 caracteres)</span>
            <input type="password" id="authPass" required minlength="6" placeholder="••••••••" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}">
          </label>
          <div class="modal-actions">
            <button type="submit" class="btn btn-primary" id="authSubmitBtn">
              ${mode === 'login' ? 'Entrar' : 'Crear cuenta y guardar'}
            </button>
          </div>
          <p class="field-msg" id="authMsg" role="status"></p>
        </form>`;

      $$('[data-auth-tab]', body).forEach(tab => tab.addEventListener('click', () => {
        mode = tab.dataset.authTab;
        renderAuthForm();
      }));

      $('#authForm', body).addEventListener('submit', async e => {
        e.preventDefault();
        const email = $('#authEmail').value.trim();
        const pass = $('#authPass').value;
        const msg = $('#authMsg');
        msg.textContent = mode === 'login' ? 'Iniciando sesión…' : 'Creando cuenta…';
        msg.className = 'field-msg';
        const res = mode === 'login'
          ? await Account.signIn(email, pass)
          : await Account.signUp(email, pass);
        msg.textContent = res.message;
        msg.className = 'field-msg ' + (res.ok ? 'ok' : 'err');
        if (res.ok && !res.pendingConfirm) {
          closeModal('authModal');
          updateAccountUI();
          toast(res.message);
          if (pendingAuthAction) {
            const act = pendingAuthAction;
            pendingAuthAction = null;
            act();
          }
        }
      });
    }
    renderAuthForm();
    openModal('authModal');
  }

  /* ---------- Ajustes (proxy en vivo y sincronización) ---------- */
  function openModal(id) { $('#' + id).classList.add('is-open'); }
  function closeModal(id) { $('#' + id).classList.remove('is-open'); }

  function openSettings() {
    const s = PriceSource.getSettings();
    const c = Account.getCloudConfig();
    $('#proxyInput').value = s.proxyBase || '';
    $('#liveEnabledInput').checked = !!s.liveEnabled;
    if ($('#supabaseAnonInput')) $('#supabaseAnonInput').value = c.anonKey || '';
    $('#proxyTestMsg').textContent = '';
    $('#proxyTestMsg').className = 'field-msg';
    openModal('settingsModal');
  }

  function saveSettingsModal() {
    const base = $('#proxyInput').value.trim();
    if (base && !/^https?:\/\//i.test(base)) {
      const m = $('#proxyTestMsg');
      m.textContent = 'La URL debe empezar por http:// o https://';
      m.className = 'field-msg err';
      return;
    }
    PriceSource.updateSettings({ proxyBase: base, liveEnabled: $('#liveEnabledInput').checked });
    if ($('#supabaseAnonInput')) {
      Account.updateCloudConfig({ anonKey: $('#supabaseAnonInput').value.trim() });
    }
    closeModal('settingsModal');
    state.lastProductResult = null;
    state.lastBasketResult = null;
    updateDataPill();
    toast(base ? 'Proxy en vivo guardado: ' + base : 'Ajustes guardados.');
  }

  async function testProxyFromModal() {
    const base = $('#proxyInput').value.trim();
    const m = $('#proxyTestMsg');
    m.textContent = 'Probando conexión…';
    m.className = 'field-msg';
    const r = await PriceSource.testProxy(base);
    m.textContent = r.message;
    m.className = 'field-msg ' + (r.ok ? 'ok' : 'err');
  }

  /* ---------- Escáner EAN-13 ---------- */
  let scanStream = null;
  let scanRAF = null;
  let scanActive = false;

  function openScan() {
    openModal('scanModal');
    $('#eanInput').value = '';
    $('#scanStatus').textContent = '';
    startCamera();
  }

  function closeScan() {
    stopCamera();
    closeModal('scanModal');
  }

  function stopCamera() {
    scanActive = false;
    if (scanRAF) cancelAnimationFrame(scanRAF);
    scanRAF = null;
    if (scanStream) {
      scanStream.getTracks().forEach(t => t.stop());
      scanStream = null;
    }
    const v = $('#scanVideo');
    if (v.srcObject) { v.srcObject = null; }
  }

  async function startCamera() {
    const msg = $('#scanMsg');
    const video = $('#scanVideo');
    if (!('BarcodeDetector' in window)) {
      msg.textContent = 'Este navegador (p. ej. Safari o Firefox) no soporta BarcodeDetector.';
      $('#scanStatus').textContent = 'Introduce los 13 dígitos del código EAN manualmente abajo (en Chrome/Edge/Android también funciona la cámara y foto).';
      return;
    }
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = scanStream;
      await video.play();
      msg.textContent = 'Encuadra el código de barras del producto…';
      const detector = new window.BarcodeDetector({ formats: ['ean_13'] });
      scanActive = true;
      const loop = async () => {
        if (!scanActive) return;
        try {
          const codes = await detector.detect(video);
          if (codes && codes.length) {
            const raw = codes[0].rawValue.replace(/\D/g, '');
            if (raw.length === 13) {
              msg.textContent = 'Código detectado: ' + raw;
              handleEan(raw);
              return;
            }
          }
        } catch (e) { /* frame no disponible */ }
        scanRAF = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) {
      msg.textContent = 'Cámara no disponible.';
      $('#scanStatus').textContent = 'El navegador ha bloqueado la cámara. Introduce el EAN a mano o sube una foto del código.';
    }
  }

  async function scanFromFile(file) {
    const status = $('#scanStatus');
    if (!('BarcodeDetector' in window)) {
      status.textContent = 'Este navegador no soporta lectura de códigos en imágenes. Introduce el EAN manualmente.';
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const detector = new window.BarcodeDetector({ formats: ['ean_13'] });
      const codes = await detector.detect(bitmap);
      if (codes && codes.length) {
        const raw = codes[0].rawValue.replace(/\D/g, '');
        if (raw.length === 13) { handleEan(raw); return; }
      }
      status.textContent = 'No se ha detectado un código EAN-13 válido en la imagen.';
    } catch (e) {
      status.textContent = 'No se pudo analizar la imagen.';
    }
  }

  function handleEan(ean) {
    const entry = PRODUCT_BY_EAN[ean];
    if (!entry) {
      if (PriceSource.isLiveConfigured()) {
        $('#scanStatus').textContent = 'EAN ' + ean + ': consultando en vivo en todas las cadenas…';
        const adHoc = createAdHocProduct('Producto EAN ' + ean, ean);
        setTimeout(() => {
          closeScan();
          toast('Consultando EAN ' + ean + ' en vivo…');
          compareProduct(adHoc);
        }, 400);
        return;
      }
      $('#scanStatus').textContent = 'EAN ' + ean + ': producto no encontrado en el catálogo actual.';
      return;
    }
    const p = entry.product;
    let extra = '';
    if (entry.chainId) {
      const chain = CHAIN_BY_ID[entry.chainId];
      const variant = p.mdd[entry.chainId];
      extra = ' Has escaneado ' + variant.brand + ' (' + chain.name + '): compararemos el equivalente de marca propia de cada cadena.';
    }
    $('#scanStatus').textContent = 'EAN ' + ean + ' identificado.' + extra;
    setTimeout(() => {
      closeScan();
      toast('Código ' + ean + ' identificado' + (entry.chainId ? ' (' + CHAIN_BY_ID[entry.chainId].name + ')' : ''));
      compareProduct(p.id);
    }, 700);
  }

  /* ---------- Eventos ---------- */
  function bindEvents() {
    $('#searchForm').addEventListener('submit', e => {
      e.preventDefault();
      runSearch($('#searchInput').value);
    });
    $('#scanBtn').addEventListener('click', openScan);
    $('#themeToggle').addEventListener('click', toggleTheme);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#accountBtn').addEventListener('click', () => openAuthModal('login'));
    $('#basketBtn').addEventListener('click', renderBasketView);
    $('#brandHome').addEventListener('click', e => { e.preventDefault(); showView('view-home'); });
    $('#backHome1').addEventListener('click', () => showView('view-home'));
    $('#backHome2').addEventListener('click', () => showView('view-home'));

    $$('[data-close]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.close;
      closeModal(id);
      if (id === 'scanModal') stopCamera();
    }));
    $$('.modal-backdrop').forEach(m => m.addEventListener('click', e => {
      if (e.target === m) {
        m.classList.remove('is-open');
        if (m.id === 'scanModal') stopCamera();
      }
    }));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        $$('.modal-backdrop.is-open').forEach(m => {
          m.classList.remove('is-open');
          if (m.id === 'scanModal') stopCamera();
        });
      }
    });

    $('#saveSettingsBtn').addEventListener('click', saveSettingsModal);
    $('#testProxyBtn').addEventListener('click', testProxyFromModal);

    $('#eanGoBtn').addEventListener('click', () => {
      const ean = $('#eanInput').value.replace(/\D/g, '');
      if (ean.length !== 13) {
        $('#scanStatus').textContent = 'Un EAN-13 tiene 13 dígitos (has introducido ' + ean.length + ').';
        return;
      }
      handleEan(ean);
    });
    $('#scanFile').addEventListener('change', e => {
      if (e.target.files && e.target.files[0]) scanFromFile(e.target.files[0]);
    });
  }

  /* ---------- Arranque ---------- */
  function init() {
    initTheme();
    renderHome();
    bindEvents();
    renderBasketBadge();
    updateAccountUI();
    updateDataPill();
    PriceSource.loadSnapshot().then(() => updateDataPill());
  }

  document.addEventListener('DOMContentLoaded', init);
})();
