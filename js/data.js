/* ============================================================
   CestaViva · data.js
   Catálogo, cadenas y matriz de homologación (marcas blancas).
   Los precios DEMO son precios de referencia (snapshot) usados
   SOLO cuando no hay proxy de precios en vivo configurado.
   En modo EN VIVO se sustituyen por los de la web de cada cadena.
   ============================================================ */

'use strict';

/* ---------- Cadenas de supermercados ---------- */
const CHAINS = [
  { id: 'mercadona', name: 'Mercadona',           initials: 'Me', color: '#0b4d8c', textColor: '#ffffff' },
  { id: 'carrefour', name: 'Carrefour',           initials: 'Ca', color: '#0f53b6', textColor: '#ffffff' },
  { id: 'lidl',      name: 'Lidl',                initials: 'Li', color: '#ffe600', textColor: '#003c7d' },
  { id: 'aldi',      name: 'Aldi',                initials: 'Al', color: '#0064b4', textColor: '#ffffff' },
  { id: 'alcampo',   name: 'Alcampo',             initials: 'Ac', color: '#cf0a2c', textColor: '#ffffff' },
  { id: 'consum',    name: 'Consum',              initials: 'Co', color: '#a50034', textColor: '#ffffff' },
  { id: 'dia',       name: 'Dia',                 initials: 'Di', color: '#e4380f', textColor: '#ffffff' },
  { id: 'eci',       name: 'El Corte Inglés',     initials: 'EC', color: '#00703c', textColor: '#ffffff' }
];

const CHAIN_BY_ID = {};
CHAINS.forEach(c => { CHAIN_BY_ID[c.id] = c; });

/* ---------- Matriz de homologación de marcas propias (regla 3) ----------
   Mapping de marcas de distribuidor (MDD) por cadena.
   Las filas marcadas "(ampliación)" complementan el mapa base del pliego. */
const MDD_MATRIX = [
  { chainId: 'mercadona', brands: [
    ['Hacendado', 'Alimentación'], ['Bosque Verde', 'Alimentación / delicatessen'],
    ['Deliplus', 'Higiene y belleza'], ['Aguado', 'Limpieza y detergente (ampliación documentada)']
  ]},
  { chainId: 'carrefour', brands: [
    ['Carrefour Classic', 'Alimentación'], ['Carrefour Eco', 'Ecológico'], ['Simpl', 'Esenciales / primer precio']
  ]},
  { chainId: 'lidl', brands: [
    ['Milbona', 'Lácteos'], ['Formil', 'Limpieza'], ['Cien', 'Higiene y cuidado personal'],
    ['Floralys', 'Papelera'], ['Combino', 'Pasta (ampliación documentada)']
  ]},
  { chainId: 'aldi', brands: [
    ['GutBio', 'Ecológico'], ['Milsani', 'Lácteos'], ['Marly', 'Droguería'], ['Tandil', 'Limpieza']
  ]},
  { chainId: 'alcampo', brands: [
    ['Auchan', 'Alimentación y hogar'], ['Cultivar', 'Frescos y ecológico']
  ]},
  { chainId: 'consum', brands: [
    ['Consum', 'Marca propia generalista'], ['Consum Eco', 'Ecológico']
  ]},
  { chainId: 'dia', brands: [
    ['DIA', 'Marca propia generalista'], ['Delicious', 'Alimentación especializada'], ['SuperPaco', 'Agua y refrescos']
  ]},
  { chainId: 'eci', brands: [
    ['(sin MDD de alimentación)', 'El Corte Inglés vende marcas de fabricante: sin marca propia homologable en la mayoría de categorías']
  ]}
];

/* ---------- Catálogo de productos ----------
   brandType:
     'fabricante' → marca comercial concreta (regla 2: comparar ESA marca exacta).
     'mdd'        → genérico / marca blanca (regla 3: equivalencia estricta por cadena).
   prices (fabricante): precio de ESA marca exacta en la web de la cadena (null = no la comercializa).
   alts (fabricante):   nota secundaria de marca propia SOLO informativa (nunca sustituye a la marca).
   mdd (genérico):      marca propia homologada de cada cadena con mismo formato (null = no disponible).
*/
const PRODUCTS = [

  /* ===== MARCAS DE FABRICANTE ===== */
  {
    id: 'f-leche-cla',
    ean: '8410255015307',
    name: 'Leche semidesnatada',
    brand: 'Central Lechera Asturiana',
    brandType: 'fabricante',
    category: 'Lácteos',
    format: 'Botella 1 L',
    unitBase: { amount: 1, unit: 'L' },
    keywords: ['leche', 'semidesnatada', 'semi', 'central lechera asturiana', 'cla', '1l', 'lacteo'],
    prices: { alcampo: 1.15, lidl: 1.17, carrefour: 1.19, consum: 1.25, dia: 1.29, eci: 1.32, mercadona: null, aldi: null },
    alts: {
      mercadona: { brand: 'Hacendado', name: 'Leche semidesnatada', format: 'Botella 1 L', price: 1.05, comparable: true },
      aldi:      { brand: 'Milsani',   name: 'Leche semidesnatada UHT', format: '1 L', price: 1.02, comparable: true }
    }
  },
  {
    id: 'f-oreo',
    ean: '8480000166106',
    name: 'Galletas de cacao rellenas de crema',
    brand: 'Oreo',
    brandType: 'fabricante',
    category: 'Desayuno y dulces',
    format: 'Paquete 220 g',
    unitBase: { amount: 220, unit: 'g' },
    keywords: ['oreo', 'galletas', 'galleta', 'cacao', 'crema', '220g', 'mondelez'],
    prices: { lidl: 1.75, alcampo: 1.79, carrefour: 1.85, consum: 1.89, dia: 1.95, eci: 2.10, mercadona: null, aldi: null },
    alts: {
      mercadona: { brand: 'Hacendado', name: 'Galletas de cacao rellenas de crema', format: '300 g', price: 1.45, comparable: false, note: 'Formato distinto (300 g vs 220 g): NO homologable, no entra en el cálculo.' },
      aldi: null
    }
  },
  {
    id: 'f-cocacola',
    ean: '5449000000996',
    name: 'Refresco de cola Original',
    brand: 'Coca-Cola',
    brandType: 'fabricante',
    category: 'Bebidas',
    format: 'Botella PET 1,5 L',
    unitBase: { amount: 1.5, unit: 'L' },
    keywords: ['coca', 'cola', 'cocacola', 'coca-cola', 'refresco', '1.5l', 'original'],
    prices: { alcampo: 2.15, carrefour: 2.19, aldi: 2.19, lidl: 2.25, consum: 2.29, mercadona: 2.35, dia: 2.35, eci: 2.55 }
  },
  {
    id: 'f-nutella',
    ean: '3017620422003',
    name: 'Crema de cacao y avellanas',
    brand: 'Nutella',
    brandType: 'fabricante',
    category: 'Desayuno y dulces',
    format: 'Tarro 400 g',
    unitBase: { amount: 400, unit: 'g' },
    keywords: ['nutella', 'crema', 'cacao', 'avellanas', '400g', 'ferrero', 'untar'],
    prices: { lidl: 4.55, alcampo: 4.69, carrefour: 4.75, consum: 4.85, dia: 4.95, eci: 5.25, mercadona: null, aldi: null },
    alts: {
      mercadona: { brand: 'Hacendado', name: 'Crema de cacao con avellanas', format: '350 g', price: 2.15, comparable: false, note: 'Formato distinto (350 g vs 400 g): NO homologable, no entra en el cálculo.' }
    }
  },
  {
    id: 'f-nescafe',
    ean: '7613036039715',
    name: 'Café soluble natural fusión',
    brand: 'Nescafé Classic',
    brandType: 'fabricante',
    category: 'Desayuno y dulces',
    format: 'Frasco 200 g',
    unitBase: { amount: 200, unit: 'g' },
    keywords: ['nescafe', 'nescafé', 'cafe', 'café', 'soluble', 'classic', '200g', 'nestle'],
    prices: { lidl: 8.49, alcampo: 8.75, carrefour: 8.95, consum: 8.99, dia: 9.15, eci: 9.45, mercadona: null, aldi: null },
    alts: {
      mercadona: { brand: 'Hacendado', name: 'Café soluble natural', format: 'Frasco 200 g', price: 6.30, comparable: true }
    }
  },
  {
    id: 'f-carbonell',
    ean: '8410322001019',
    name: 'Aceite de oliva virgen extra',
    brand: 'Carbonell',
    brandType: 'fabricante',
    category: 'Aceite y especias',
    format: 'Botella 1 L',
    unitBase: { amount: 1, unit: 'L' },
    keywords: ['aceite', 'oliva', 'virgen', 'extra', 'aove', 'carbonell', '1l'],
    prices: { alcampo: 12.49, lidl: 12.95, carrefour: 12.99, consum: 13.29, dia: 13.49, eci: 14.25, mercadona: null, aldi: null },
    alts: {
      mercadona: { brand: 'Hacendado', name: 'Aceite de oliva virgen extra', format: 'Botella 1 L', price: 9.15, comparable: true },
      aldi:      { brand: 'GutBio',    name: 'AOVE ecológico', format: '750 ml', price: 8.75, comparable: false, note: 'Solo ecológico en 750 ml (categoría y formato distintos): NO homologable.' }
    }
  },
  {
    id: 'f-ariel',
    ean: '4015000999001',
    name: 'Detergente líquido lavadora',
    brand: 'Ariel',
    brandType: 'fabricante',
    category: 'Limpieza',
    format: 'Botella 40 lavados',
    unitBase: { amount: 40, unit: 'lavados' },
    keywords: ['ariel', 'detergente', 'lavadora', 'liquido', '40', 'lavados', 'pg'],
    prices: { lidl: 7.99, alcampo: 8.15, carrefour: 8.25, consum: 8.35, dia: 8.49, eci: 8.95, mercadona: null, aldi: null },
    alts: {
      mercadona: { brand: 'Aguado', name: 'Detergente líquido lavadora', format: '40 lavados', price: 5.95, comparable: true },
      aldi:      { brand: 'Tandil', name: 'Detergente líquido lavadora', format: '40 lavados', price: 5.45, comparable: true }
    }
  },
  {
    id: 'f-colgate',
    ean: '8714789692204',
    name: 'Pasta dentífrica Total 12',
    brand: 'Colgate',
    brandType: 'fabricante',
    category: 'Higiene',
    format: 'Tubo 75 ml',
    unitBase: { amount: 75, unit: 'ml' },
    keywords: ['colgate', 'pasta', 'dentifrica', 'dentífrica', 'dientes', 'total', '12', '75ml'],
    prices: { lidl: 2.95, alcampo: 3.05, carrefour: 3.15, consum: 3.25, dia: 3.45, eci: 3.55, mercadona: null, aldi: null },
    alts: {
      mercadona: { brand: 'Deliplus', name: 'Pasta dentífrica completa', format: 'Tubo 75 ml', price: 1.85, comparable: true }
    }
  },

  /* ===== PRODUCTOS GENÉRICOS / MARCA BLANCA (equivalencia estricta por cadena) ===== */
  {
    id: 'm-leche',
    name: 'Leche semidesnatada (marca del supermercado)',
    baseName: 'Leche semidesnatada',
    brandType: 'mdd',
    category: 'Lácteos',
    format: 'Botella 1 L',
    unitBase: { amount: 1, unit: 'L' },
    keywords: ['leche', 'semidesnatada', 'semi', 'marca blanca', 'marca propia', 'generica', 'hacendado', 'milbona', '1l'],
    mdd: {
      mercadona: { brand: 'Hacendado', price: 1.05, ean: '8480001000014' },
      carrefour: { brand: 'Carrefour Classic', price: 1.09, ean: '8480001000021' },
      lidl:      { brand: 'Milbona', price: 0.99, ean: '8480001000038' },
      aldi:      { brand: 'Milsani', price: 1.02, ean: '8480001000045' },
      alcampo:   { brand: 'Auchan', price: 1.12, ean: '8480001000052' },
      consum:    { brand: 'Consum', price: 1.15, ean: '8480001000069' },
      dia:       { brand: 'DIA', price: 1.09, ean: '8480001000076' },
      eci:       null
    },
    naNotes: { eci: 'El Corte Inglés no comercializa marca propia de leche: solo marcas de fabricante.' }
  },
  {
    id: 'm-yogur',
    name: 'Yogur natural (marca del supermercado)',
    baseName: 'Yogur natural',
    brandType: 'mdd',
    category: 'Lácteos',
    format: 'Pack 4×125 g',
    unitBase: { amount: 500, unit: 'g' },
    keywords: ['yogur', 'yogurt', 'natural', 'marca blanca', 'marca propia', 'pack', '4x125'],
    mdd: {
      mercadona: { brand: 'Hacendado', price: 1.35, ean: '8480001000083' },
      carrefour: { brand: 'Carrefour Classic', price: 1.25, ean: '8480001000090' },
      lidl:      { brand: 'Milbona', price: 1.15, ean: '8480001000106' },
      aldi:      { brand: 'Milsani', price: 1.19, ean: '8480001000113' },
      alcampo:   { brand: 'Auchan', price: 1.29, ean: '8480001000120' },
      consum:    { brand: 'Consum', price: 1.35, ean: '8480001000137' },
      dia:       { brand: 'DIA', price: 1.19, ean: '8480001000144' },
      eci:       null
    },
    naNotes: { eci: 'Sin marca propia homologable de yogur natural 4×125 g.' }
  },
  {
    id: 'm-detergente',
    name: 'Detergente líquido lavadora (marca del supermercado)',
    baseName: 'Detergente líquido lavadora',
    brandType: 'mdd',
    category: 'Limpieza',
    format: 'Botella 40 lavados',
    unitBase: { amount: 40, unit: 'lavados' },
    keywords: ['detergente', 'lavadora', 'liquido', 'marca blanca', 'formil', 'tandil', 'aguado', '40 lavados'],
    mdd: {
      mercadona: { brand: 'Aguado', price: 5.95, ean: '8480001000151' },
      carrefour: { brand: 'Carrefour', price: 6.25, ean: '8480001000168' },
      lidl:      { brand: 'Formil', price: 4.49, ean: '8480001000175' },
      aldi:      { brand: 'Tandil', price: 4.29, ean: '8480001000182' },
      alcampo:   { brand: 'Auchan', price: 6.75, ean: '8480001000199' },
      consum:    { brand: 'Consum', price: 6.45, ean: '8480001000205' },
      dia:       { brand: 'DIA', price: 6.15, ean: '8480001000212' },
      eci:       null
    },
    naNotes: { eci: 'Sin marca propia homologable de detergente de lavadora.' }
  },
  {
    id: 'm-papel',
    name: 'Papel higiénico doble capa (marca del supermercado)',
    baseName: 'Papel higiénico doble capa',
    brandType: 'mdd',
    category: 'Droguería y papelera',
    format: '12 rollos',
    unitBase: { amount: 12, unit: 'rollos' },
    keywords: ['papel', 'higienico', 'higiénico', 'wc', 'rollos', '12', 'marca blanca', 'floralys', 'deliplus'],
    mdd: {
      mercadona: { brand: 'Deliplus', price: 4.10, ean: '8480001000229' },
      carrefour: { brand: 'Carrefour', price: 4.35, ean: '8480001000236' },
      lidl:      { brand: 'Floralys', price: 3.99, ean: '8480001000243' },
      alcampo:   { brand: 'Auchan', price: 4.55, ean: '8480001000250' },
      consum:    { brand: 'Consum', price: 4.25, ean: '8480001000267' },
      dia:       { brand: 'DIA', price: 4.35, ean: '8480001000274' },
      aldi:      null,
      eci:       null
    },
    naNotes: {
      aldi: 'Sin formato homologable de 12 rollos de doble capa en su web.',
      eci: 'Sin marca propia homologable de papel higiénico.'
    }
  },
  {
    id: 'm-gel',
    name: 'Gel de ducha (marca del supermercado)',
    baseName: 'Gel de ducha',
    brandType: 'mdd',
    category: 'Higiene',
    format: 'Botella 750 ml',
    unitBase: { amount: 0.75, unit: 'L' },
    keywords: ['gel', 'ducha', '750', 'marca blanca', 'cien', 'deliplus', 'higiene'],
    mdd: {
      mercadona: { brand: 'Deliplus', price: 0.95, ean: '8480001000281' },
      carrefour: { brand: 'Carrefour', price: 1.05, ean: '8480001000298' },
      lidl:      { brand: 'Cien', price: 0.99, ean: '8480001000304' },
      aldi:      { brand: 'Marly', price: 0.89, ean: '8480001000311' },
      alcampo:   { brand: 'Auchan', price: 1.19, ean: '8480001000328' },
      consum:    { brand: 'Consum', price: 1.15, ean: '8480001000335' },
      dia:       { brand: 'DIA', price: 0.99, ean: '8480001000342' },
      eci:       null
    },
    naNotes: { eci: 'Sin marca propia homologable de gel de ducha.' }
  },
  {
    id: 'm-espaguetis',
    name: 'Espaguetis (marca del supermercado)',
    baseName: 'Espaguetis',
    brandType: 'mdd',
    category: 'Pasta y arroz',
    format: 'Paquete 500 g',
    unitBase: { amount: 500, unit: 'g' },
    keywords: ['espaguetis', 'espagueti', 'pasta', '500', 'marca blanca', 'combino', 'hacendado'],
    mdd: {
      mercadona: { brand: 'Hacendado', price: 0.89, ean: '8480001000359' },
      carrefour: { brand: 'Carrefour Classic', price: 0.95, ean: '8480001000366' },
      lidl:      { brand: 'Combino', price: 0.75, ean: '8480001000373' },
      alcampo:   { brand: 'Auchan', price: 0.99, ean: '8480001000380' },
      consum:    { brand: 'Consum', price: 1.05, ean: '8480001000397' },
      dia:       { brand: 'DIA', price: 0.99, ean: '8480001000403' },
      aldi:      null,
      eci:       null
    },
    naNotes: {
      aldi: 'Solo formato de 1 kg en su web: formato distinto, NO homologable.',
      eci: 'Sin marca propia homologable de pasta.'
    }
  },
  {
    id: 'm-aove',
    name: 'Aceite de oliva virgen extra (marca del supermercado)',
    baseName: 'Aceite de oliva virgen extra',
    brandType: 'mdd',
    category: 'Aceite y especias',
    format: 'Botella 1 L',
    unitBase: { amount: 1, unit: 'L' },
    keywords: ['aceite', 'oliva', 'virgen', 'extra', 'aove', 'marca blanca', 'hacendado', '1l'],
    mdd: {
      mercadona: { brand: 'Hacendado', price: 9.15, ean: '8480001000410' },
      carrefour: { brand: 'Carrefour', price: 9.65, ean: '8480001000427' },
      consum:    { brand: 'Consum', price: 9.45, ean: '8480001000434' },
      dia:       { brand: 'DIA', price: 9.85, ean: '8480001000441' },
      alcampo:   { brand: 'Auchan', price: 9.95, ean: '8480001000458' },
      lidl:      null,
      aldi:      null,
      eci:       null
    },
    naNotes: {
      lidl: 'Sin AOVE de marca propia en formato 1 L homologable en su web (solo marcas externas).',
      aldi: 'Solo formato ecológico GutBio de distinto volumen: NO homologable.',
      eci: 'Sin marca propia homologable de AOVE.'
    }
  }
];

/* ---------- Índice de productos y EAN ---------- */
const PRODUCT_BY_ID = {};
const PRODUCT_BY_EAN = {};
PRODUCTS.forEach(p => {
  PRODUCT_BY_ID[p.id] = p;
  if (p.brandType === 'fabricante' && p.ean) PRODUCT_BY_EAN[p.ean] = { product: p, chainId: null };
  if (p.brandType === 'mdd' && p.mdd) {
    Object.keys(p.mdd).forEach(chainId => {
      const v = p.mdd[chainId];
      if (v && v.ean) PRODUCT_BY_EAN[v.ean] = { product: p, chainId };
    });
  }
});

/* Búsquedas sugeridas */
const POPULAR = [
  { label: 'Oreo 220 g', id: 'f-oreo' },
  { label: 'Central Lechera Asturiana', id: 'f-leche-cla' },
  { label: 'Nutella 400 g', id: 'f-nutella' },
  { label: 'Coca-Cola 1,5 L', id: 'f-cocacola' },
  { label: 'AOVE Carbonell', id: 'f-carbonell' },
  { label: 'Leche marca blanca', id: 'm-leche' },
  { label: 'Detergente marca blanca', id: 'm-detergente' },
  { label: 'AOVE marca blanca', id: 'm-aove' }
];

/* Export para tests en Node */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CHAINS, CHAIN_BY_ID, MDD_MATRIX, PRODUCTS, PRODUCT_BY_ID, PRODUCT_BY_EAN, POPULAR };
}
