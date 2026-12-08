# 🛒 CestaViva

**Comparador de precios de la cesta de la compra en España** entre Mercadona, Carrefour, Lidl, Aldi, Alcampo, Consum, Dia y El Corte Inglés, con:

- 🎯 **Comparativa de marca exacta**: si buscas *Oreo 220 g* o *Leche semidesnatada 1 L Central Lechera Asturiana*, se compara **ese mismo producto, marca y formato** en todas las cadenas. Si una cadena no lo vende → **«No disponible»** (nunca se sustituye por otra marca sin avisar).
- ⚖️ **Homologación estricta de marcas blancas**: para productos genéricos se identifica la marca propia de cada cadena (Hacendado, Carrefour Classic, Milbona, Milsani, Auchan, Consum, DIA…) exigiendo **idéntica cantidad, unidades, formato, peso o volumen**. Los formatos distintos quedan excluidos del cálculo.
- 🧺 **Cesta completa**: supermercado ganador, ranking de menor a mayor importe (con número de productos comparados), ahorro frente a la opción más cara, **estrategia de cesta dividida en 2 tiendas** y desglose artículo por artículo.
- 📷 **Escaneo EAN-13** con la cámara (BarcodeDetector) o desde foto.
- ☀️ **Modo claro por defecto** y 🌙 **modo oscuro** conmutable.

## Ejecutar

Es una web estática sin dependencias. Usa el servidor incluido (envía cabeceras anti-caché para que siempre se sirva la última versión):

```bash
python3 server.py 8080
```

Abre `http://localhost:8080`. (Alternativa: `python3 -m http.server 8080`, aunque sin cabeceras anti-caché el navegador puede quedarse con versiones antiguas de CSS/JS.)

## Datos en vivo: transparencia total

El pliego exige **precios en vivo de la web oficial de cada cadena**. Dos limitaciones técnicas reales:

1. Las webs de supermercados **bloquean peticiones directas desde el navegador** (CORS, Akamai, Cloudflare, cookies de sesión/almacén).
2. Este entorno de desarrollo no tiene salida a internet hacia esos dominios.

Por eso la app funciona con una **arquitectura de fuente de datos intercambiable**:

| Modo | Cuándo se usa | Cómo se marca en la UI |
|---|---|---|
| **EN VIVO** | Hay proxy configurado (⚙️) y responde | Píldora verde «EN VIVO» + punto verde por precio |
| **DEMO** | Sin proxy | Píldora ámbar «DEMO» + punto ámbar por precio |

Los precios DEMO son **precios de referencia** de un catálogo de prueba, señalados siempre como tales. **Nunca se presentan como precios en vivo.**

### Activar el modo EN VIVO

1. Despliega el proxy de ejemplo `worker/price-proxy.example.js` (Cloudflare Workers, Node, etc.). Desde un servidor sí se puede consultar la web de cada cadena (p. ej. la API pública de categorías de Mercadona).
2. Abre ⚙️ en la app, pega la URL del proxy y pulsa **Probar conexión**.
3. A partir de ese momento, **cada búsqueda, escaneo y cálculo de cesta interroga el proxy por cadena y producto**, con la hora de verificación en pantalla y respaldo transparente si una consulta falla.

Contrato del proxy (`GET {base}/{cadena}?ean=…&q=…&format=…&brand=…`):

```json
{ "found": true,  "title": "Galletas Oreo 220 g", "brand": "Oreo",
  "price": 1.79, "unit": "220 g", "url": "https://…" }
```
```json
{ "found": false }
```

## Estructura

```
index.html                  · interfaz (vistas A y B del pliego)
css/styles.css              · modo claro/oscuro, diseño responsive
js/data.js                  · cadenas, catálogo y matriz de homologación MDD
js/live.js                  · fuente de precios: proxy en vivo + respaldo demo
js/engine.js                · motor: búsqueda, homologación, ranking y cesta dividida
js/app.js                   · UI: eventos, escáner EAN-13, render
worker/price-proxy.example.js · proxy de precios en vivo (ejemplo desplegable)
tests/engine.test.js        · tests del motor (node tests/engine.test.js)
```

## Tests

```bash
node tests/engine.test.js
```

Verifica ordenación, homologación estricta, exclusión de no disponibles, ganador con equidad de cobertura y el optimizador de cesta dividida.

> Mercadona, Carrefour, Lidl, Aldi, Alcampo, Consum, Dia y El Corte Inglés son marcas de sus respectivos titulares; se citan con fines informativos de comparación de precios.
