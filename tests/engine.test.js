/* ============================================================
   CestaViva · tests/engine.test.js
   Tests del motor de comparación (sin dependencias):
     node tests/engine.test.js
   ============================================================ */

'use strict';

const path = require('path');
const dataModule = require(path.join(__dirname, '..', 'js', 'data.js'));

// En el navegador data.js expone globales; en Node los inyectamos
// explícitamente antes de cargar el motor (mismo contrato de globals).
['CHAINS', 'CHAIN_BY_ID', 'MDD_MATRIX', 'PRODUCTS', 'PRODUCT_BY_ID', 'PRODUCT_BY_EAN', 'POPULAR']
  .forEach(k => { global[k] = dataModule[k]; });
global.PriceSource = require(path.join(__dirname, '..', 'js', 'live.js')).PriceSource;

const { Engine } = require(path.join(__dirname, '..', 'js', 'engine.js'));
const { CHAINS, PRODUCTS, PRODUCT_BY_ID, PRODUCT_BY_EAN } = dataModule;

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  ✔ ' + name); }
  else { failed++; console.error('  ✘ ' + name + (extra ? ' → ' + extra : '')); }
}

(async () => {

  console.log('\n[1] Búsqueda en catálogo');
  const r1 = Engine.searchCatalog('Leche semidesnatada 1L Central Lechera Asturiana');
  check('encuentra la leche de CLA', r1.length > 0 && r1[0].product.id === 'f-leche-cla', JSON.stringify(r1.map(r => r.product.id)));
  const r2 = Engine.searchCatalog('oreo');
  check('encuentra Oreo', r2.length > 0 && r2[0].product.id === 'f-oreo');
  const r3 = Engine.searchCatalog('8480000166106');
  check('busca por EAN-13 exacto', r3.length === 1 && r3[0].byEan && r3[0].product.id === 'f-oreo');
  const r4 = Engine.searchCatalog('leche marca blanca');
  check('encuentra genérico MDD', r4.some(r => r.product.id === 'm-leche'));
  check('sin resultados para palabrería', Engine.searchCatalog('xyzabc').length === 0);

  console.log('\n[2] Marca exacta (regla 2): Oreo en cadenas');
  const oreo = await Engine.resolveProduct(PRODUCT_BY_ID['f-oreo']);
  check('6 cadenas venden Oreo exacto', oreo.ok.length === 6, 'ok=' + oreo.ok.length);
  check('ordenado de más barato a más caro', oreo.ok.every((r, i) => i === 0 || oreo.ok[i - 1].price <= r.price));
  check('la más barata es Lidl (1,75)', oreo.best.chainId === 'lidl' && Math.abs(oreo.best.price - 1.75) < 1e-9);
  check('Mercadona NO disponible (no vende Oreo)', oreo.na.some(r => r.chainId === 'mercadona'));
  const mNa = oreo.na.find(r => r.chainId === 'mercadona');
  check('Mercadona: nota de marca propia con formato NO homologable', mNa.alt && mNa.alt.comparable === false);
  check('Aldi: sin alternativa de marca propia', oreo.na.some(r => r.chainId === 'aldi' && !r.alt));
  check('ahorro = peor − mejor', Math.abs(oreo.savings - (2.10 - 1.75)) < 1e-9);

  console.log('\n[3] Homologación estricta MDD (regla 3): leche marca blanca');
  const leche = await Engine.resolveProduct(PRODUCT_BY_ID['m-leche']);
  check('7 cadenas con equivalente exacto', leche.ok.length === 7, 'ok=' + leche.ok.length);
  check('cada cadena usa SU marca propia', leche.ok.every(r => {
    const expected = { mercadona: 'Hacendado', carrefour: 'Carrefour Classic', lidl: 'Milbona', aldi: 'Milsani', alcampo: 'Auchan', consum: 'Consum', dia: 'DIA' }[r.chainId];
    return r.brand === expected;
  }));
  check('El Corte Inglés NO disponible (sin MDD de leche)', leche.na.length === 1 && leche.na[0].chainId === 'eci');

  console.log('\n[4] Formato distinto excluido (regla 4): espaguetis MDD');
  const esp = await Engine.resolveProduct(PRODUCT_BY_ID['m-espaguetis']);
  check('Aldi excluido (solo 1 kg, no homologable)', esp.na.some(r => r.chainId === 'aldi'));

  console.log('\n[5] Cesta completa: ranking, ganador y ahorro');
  const basket = [
    { productId: 'f-leche-cla', qty: 6 },
    { productId: 'f-oreo', qty: 2 },
    { productId: 'f-cocacola', qty: 3 },
    { productId: 'm-aove', qty: 2 },
    { productId: 'm-papel', qty: 1 }
  ];
  const res = await Engine.computeBasket(basket);
  check('5 líneas en el desglose', res.breakdown.length === 5);
  check('ranking ordenado por cobertura desc y menor importe asc', res.ranking.every((s, i) => {
    if (i === 0) return true;
    const prev = res.ranking[i - 1];
    return prev.count > s.count || (prev.count === s.count && prev.total <= s.total + 1e-9);
  }));
  check('el ganador ocupa el puesto 1 del ranking', res.ranking[0].chainId === res.winner.chainId);
  check('14 uds. totales', res.totalUnits === 14);
  const expectedLidl = 6 * 1.17 + 2 * 1.75 + 3 * 2.25 + 1 * 3.99; // sin AOVE MDD (no disponible en Lidl)
  const lidlStat = res.chainStats.find(s => s.chainId === 'lidl');
  check('Lidl excluye el AOVE no disponible de su total', Math.abs(lidlStat.total - expectedLidl) < 1e-9, lidlStat.total + ' vs ' + expectedLidl);
  check('el ganador tiene la cobertura máxima', res.winner.count === res.maxCount);
  check('ahorro = más cara (misma cobertura) − ganador', Math.abs(res.savings - (res.expensive.total - res.winner.total)) < 1e-9);

  console.log('\n[6] Cesta dividida (estrategia 2 tiendas)');
  check('existe estrategia de split', !!res.split);
  check('la mejor pareja cubre ≥ que el ganador único', res.split.coverage >= res.maxCount);
  const manualSplit = res.split.assignment.reduce((s, x) => s + x.price * basket.find(b => b.productId === x.productId).qty, 0);
  check('total del split = suma de asignaciones', Math.abs(res.split.total - manualSplit) < 1e-9);
  check('cada ítem asignado a la tienda más barata de la pareja', res.split.assignment.every(x => {
    const a = res.split.chainA, b = res.split.chainB;
    const sa = res.chainStats.find(s => s.chainId === a.id), sb = res.chainStats.find(s => s.chainId === b.id);
    const la = sa.lineTotals[x.productId], lb = sb.lineTotals[x.productId];
    if (la && lb) return (x.in === 'a' ? la.price <= lb.price : lb.price < la.price);
    return (x.in === 'a' && la) || (x.in === 'b' && lb);
  }));
  check('mejora ≥ 0 frente al ganador (cuando misma cobertura)', res.split.gainsCoverage || res.split.improvement >= -1e-9);

  console.log('\n[7] Cesta de solo marca blanca');
  const res2 = await Engine.computeBasket([
    { productId: 'm-leche', qty: 2 },
    { productId: 'm-yogur', qty: 1 },
    { productId: 'm-gel', qty: 1 }
  ]);
  check('ECI sin ningún equivalente → no entra en ranking', !res2.ranking.some(s => s.chainId === 'eci'));

  console.log('\n[8] Utilidades');
  check('formato es-ES de moneda', Engine.fmtEUR(1.5) === '1,50 €' || /1,50/.test(Engine.fmtEUR(1.5)), Engine.fmtEUR(1.5));
  check('precio por unidad (€/100 g)', Engine.unitPriceLabel(2.20, { amount: 220, unit: 'g' }).text === '1,00 €/100 g' || /1,00/.test(Engine.unitPriceLabel(2.20, { amount: 220, unit: 'g' }).text));
  check('EAN de variante MDD resoluble', !!PRODUCT_BY_EAN['8480001000014']);

  console.log('\n[9] Regresiones: consulta en vivo, MDD_MATRIX y cesta sin ganador');
  const mddParams = global.PriceSource.buildLiveQueryParams(PRODUCT_BY_ID['m-leche'], PRODUCT_BY_ID['m-leche'].mdd.mercadona);
  check('MDD live query usa marca propia y EAN de variante', mddParams.brand === 'Hacendado' && mddParams.ean === '8480001000014', JSON.stringify(mddParams));
  check('MDD live query no contiene undefined ni texto de catálogo', !/undefined|marca del supermercado/i.test(mddParams.q), mddParams.q);
  const beforeProxy = global.PriceSource.getSettings().proxyBase;
  const badTest = await global.PriceSource.testProxy('ftp://invalido');
  check('testProxy rechaza esquema inválido sin guardar cambios', !badTest.ok && global.PriceSource.getSettings().proxyBase === beforeProxy);
  const mercadonaMdd = dataModule.MDD_MATRIX.find(m => m.chainId === 'mercadona');
  check('Mercadona MDD: Bosque Verde es limpieza y no existe Aguado',
    mercadonaMdd.brands.some(b => b[0] === 'Bosque Verde' && /limpieza/i.test(b[1])) &&
    !mercadonaMdd.brands.some(b => b[0] === 'Aguado'));
  const adHocRes = await Engine.computeBasket([{
    productId: 'live-test',
    qty: 1,
    product: { id: 'live-test', name: 'Producto inexistente', brandType: 'fabricante', adHoc: true }
  }]);
  check('cesta sin disponibilidad devuelve winner=null y ranking vacío', adHocRes && adHocRes.winner === null && adHocRes.ranking.length === 0);

  console.log('\n[10] Cuenta por email, favoritos y búsquedas recurrentes');
  const { Account } = require(path.join(__dirname, '..', 'js', 'account.js'));
  const badAuth = await Account.signUp('correo-invalido', '123456');
  check('rechaza email inválido', !badAuth.ok);
  const okAuth = await Account.signUp('usuario@topcesta.es', 'clave123');
  check('registro con email válido inicia sesión', okAuth.ok && Account.isLoggedIn() && Account.getUser().email === 'usuario@topcesta.es');
  Account.saveSearch('Aceite oliva Hojiblanca');
  check('guarda búsqueda recurrente', Account.isSearchSaved('aceite oliva hojiblanca') && Account.getSavedSearches().length === 1);
  Account.toggleFavorite(PRODUCT_BY_ID['f-oreo']);
  check('guarda producto favorito', Account.isFavorite('f-oreo') && Account.getFavorites().length === 1);
  Account.signOut();
  check('al cerrar sesión oculta favoritos y búsquedas', !Account.isLoggedIn() && Account.getFavorites().length === 0);
  const reLogin = await Account.signIn('usuario@topcesta.es', 'clave123');
  check('al volver a iniciar sesión recupera favoritos y búsquedas', reLogin.ok && Account.isFavorite('f-oreo') && Account.isSearchSaved('Aceite oliva Hojiblanca'));

  console.log('\n──────────────────────────────');
  console.log('✔ ' + passed + ' pruebas superadas · ✘ ' + failed + ' fallidas');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
