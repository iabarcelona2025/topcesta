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
    const live = PriceSource.isLiveConfigured();
    const res = state.lastProductResult || state.lastBasketResult;
    pill.classList.remove('is-live', 'is-mixed');
    if (live && res && res.sources) {
      if (res.sources.demo === 0 && res.sources.live > 0) { pill.classList.add('is-live'); txt.textContent = hasProxy ? 'EN VIVO' : 'ACTUALIZADO'; }
      else { pill.classList.add('is-mixed'); txt.textContent = 'MIXTO'; }
    } else if (hasProxy) {
      pill.classList.add('is-live'); txt.textContent = 'EN VIVO';
    } else if (snapMeta) {
      pill.classList.add('is-live'); txt.textContent = 'ACTUALIZADO';
    } else {
      txt.textContent = 'DEMO';
    }

    const snapDate = snapMeta && snapMeta.updatedAt
      ? new Date(snapMeta.updatedAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })
      : null;

    if (hasProxy) {
      $('#footerSource').innerHTML = 'Modo de datos actual: <b>EN VIVO vía proxy</b>. Las consultas fallidas muestran catálogo diario o referencia (DEMO).';
    } else if (snapMeta) {
      $('#footerSource').innerHTML = `Modo de datos actual: <b>Catálogo actualizado automáticamente</b> (${snapMeta.count} productos · última actualización: ${esc(snapDate)} · cadenas: ${esc(snapMeta.chains.join(', '))}).`;
      const notice = $('#homeNotice');
      if (notice) {
        notice.innerHTML = `<b>Precios reales actualizados:</b> catálogo diario cargado automáticamente (${snapMeta.count} productos · actualizado el <b>${esc(snapDate)}</b> en ${esc(snapMeta.chains.join(', '))}). Las cadenas sin dato diario se marcan con punto ámbar (DEMO).`;
      }
    } else {
      $('#footerSource').innerHTML = 'Modo de datos actual: <b>DEMO</b> (precios de referencia). Configura un proxy en vivo en ⚙️ para consultar precios en tiempo real.';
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
    const id = 'live-' + (cleanEan || Engine.normalize(query).replace(/\s+/g, '-').slice(0, 40) || Date.now());
    const p = {
      id,
      ean: cleanEan || null,
      name: (extra && extra.name) || (cleanEan ? ('Producto EAN ' + cleanEan) : query),
      baseName: (extra && extra.baseName) || (cleanEan ? '' : query),
      brand: (extra && extra.brand) || null,
      brandType: 'fabricante',
      category: (extra && extra.category) || 'Catálogo actualizado',
      format: (extra && extra.format) || 'Formato consultado en vivo',
      adHoc: true
    };
    PRODUCT_BY_ID[id] = p;
    return p;
  }

  function runSearch(query) {
    const q = (query || '').trim();
    if (!q) { toast('Escribe un producto, una marca o un código EAN-13.'); return; }

    const matches = Engine.searchCatalog(q);

    if (matches.length === 0) {
      if (PriceSource.hasSnapshot()) {
        const snapMatches = PriceSource.searchSnapshot(q, 6);
        if (snapMatches.length === 1) {
          const it = snapMatches[0];
          compareProduct(createAdHocProduct(it.n, it.e || '', { name: it.n, baseName: it.n, brand: it.b || null, format: it.u || 'Unidad' }));
          return;
        }
        if (snapMatches.length > 1) {
          const pickerMatches = snapMatches.map(it => ({
            product: createAdHocProduct(it.n, it.e || '', { name: it.n, baseName: it.n, brand: it.b || null, format: it.u || 'Unidad' }),
            score: 20
          }));
          renderPicker(q, pickerMatches);
          return;
        }
      }
      if (PriceSource.isLiveConfigured()) {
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
          <p>El catálogo de esta demo incluye ${PRODUCTS.length} productos de prueba (marcas de fabricante y genéricos de marca blanca).<br>
          Configura un <b>proxy en vivo</b> en ⚙️ para buscar cualquier producto directamente en las webs de los supermercados.</p>
        </div>`;
      return;
    }

    if (matches.length === 1 || matches[0].score >= 40) {
      compareProduct(matches[0].product.id);
      return;
    }
    renderPicker(q, matches);
  }

  function renderPicker(query, matches) {
    showView('view-product');
    $('#productResult').innerHTML = `
      <div class="section-title">Resultados para «${esc(query)}» · selecciona el producto exacto</div>
      <div class="picker-grid">
        ${matches.map(m => {
          const p = m.product;
          const tag = p.brandType === 'fabricante'
            ? '<span class="tag tag-fab">Marca de fabricante</span>'
            : '<span class="tag tag-mdd">Genérico · marca blanca</span>';
          const sub = p.brandType === 'fabricante'
            ? `${esc(p.brand)} · ${esc(p.format)}`
            : `Equivalente de marca propia por cadena · ${esc(p.format)}`;
          return `<button type="button" class="picker-card" data-product="${esc(p.id)}">
            <div class="pc-main">
              <div class="pc-title">${esc(p.name)}</div>
              <div class="pc-sub">${sub}</div>
              <div class="pc-hint">${tag} ${esc(p.category)}${p.ean ? ' · EAN ' + esc(p.ean) : ''}</div>
            </div>
          </button>`;
        }).join('')}
      </div>
      <p class="checked-line">💡 Si buscas <b>una marca concreta</b>, elige la tarjeta «Marca de fabricante»: se comparará esa misma marca en todas las cadenas.
      Si buscas <b>lo más barato en marca blanca</b>, elige el genérico y homologaremos la marca propia de cada cadena.</p>`;
    $$('.picker-card').forEach(btn => btn.addEventListener('click', () => {
      compareProduct(btn.dataset.product);
    }));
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
        <div><b>${isLive ? 'Consultando precio en vivo' : 'Cargando comparativa de referencia (DEMO)'} de ${esc(product.brand || product.baseName || product.name)}…</b></div>
        <div class="scan-note">${isLive ? 'Interrogando la web oficial de ' + esc(chainList) : 'Comparando catálogo de referencia en ' + esc(chainList)} · homologación estricta de formato</div>
      </div>`;

    if (!isLive) {
      await new Promise(r => setTimeout(r, 150));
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
              ? '<span class="tag tag-fab">Búsqueda en vivo · consulta directa</span>'
              : (isFab
                ? '<span class="tag tag-fab">Marca de fabricante · comparativa de marca exacta</span>'
                : '<span class="tag tag-mdd">Genérico · marca blanca homologada por cadena</span>')}
            <span class="tag" style="background:var(--neutral-soft);color:var(--text-2)">${esc(p.category)}</span>
          </div>
          <h2>${esc(p.name)}</h2>
          ${p.adHoc
            ? `<p class="ph-brand">Consulta directa a través del proxy en vivo</p>`
            : (isFab
              ? `<p class="ph-brand">Marca buscada: <b>${esc(p.brand)}</b></p>`
              : `<p class="ph-brand">Se compara la <b>marca propia equivalente</b> de cada cadena</p>`)}
          <div class="ph-meta">
            <span>📦 ${esc(p.format)}</span>
            ${p.ean ? `<span>barcode · EAN-13 ${esc(p.ean)}</span>` : '<span>barcode · un EAN por cadena (marca propia)</span>'}
          </div>
        </div>
        <div class="ph-actions">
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
      return `
      <div class="price-row ${i === 0 ? 'is-best' : ''}">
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
        <div class="src">
          <span class="src-dot ${r.source}" title="${r.source === 'live' ? 'Precio consultado en vivo en la web de la cadena' : 'Precio de referencia (DEMO): sin proxy en vivo'}"></span>
          <span class="src-label">${r.source === 'live' ? 'EN VIVO' : 'DEMO'}</span>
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
        <span>${liveCount > 0 ? liveCount + ' de ' + res.ok.length + ' precios consultados en vivo' : 'Sin proxy en vivo: precios de referencia (punto ámbar)'}</span>
        <button class="btn btn-ghost btn-sm" id="refreshProduct">↻ Volver a consultar</button>
      </div>`;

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
        <div><b>${isLive ? 'Consultando precios en vivo de la cesta completa…' : 'Calculando comparativa de referencia (DEMO)…'}</b></div>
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
                    return `<td class="ok ${isBest ? 'best' : ''}">${fmt(c.price)}<span class="brandline">${esc(c.brand)}</span></td>`;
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

  /* ---------- Ajustes (proxy en vivo) ---------- */
  function openModal(id) { $('#' + id).classList.add('is-open'); }
  function closeModal(id) { $('#' + id).classList.remove('is-open'); }

  function openSettings() {
    const s = PriceSource.getSettings();
    $('#proxyInput').value = s.proxyBase || '';
    $('#liveEnabledInput').checked = !!s.liveEnabled;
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
    closeModal('settingsModal');
    state.lastProductResult = null;
    state.lastBasketResult = null;
    updateDataPill();
    toast(base ? 'Fuente en vivo guardada: ' + base : 'Modo DEMO activado (sin proxy).');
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
      $('#scanStatus').textContent = 'EAN ' + ean + ': producto no identificado en el catálogo de esta demo. Configura un proxy en vivo en ⚙️ para consultarlo en las cadenas.';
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
    updateDataPill();
    PriceSource.loadSnapshot().then(() => updateDataPill());
  }

  document.addEventListener('DOMContentLoaded', init);
})();
