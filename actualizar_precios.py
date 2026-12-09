#!/usr/bin/env python3
"""Actualizador diario de precios para TopCesta / CestaViva.

1. Consulta precios reales de varias cadenas de supermercados en España
   (Mercadona catálogo completo + búsquedas en Consum, Dia, Alcampo y Carrefour
   con degradación segura si alguna cadena bloquea peticiones desde datacenter).
2. Actualiza la tabla `precios_supermercados` en Supabase mediante upsert compuesto.
3. Genera `data/precios-actualizados.json` para que la web en GitHub Pages muestre
   precios reales actualizados sin necesidad de proxy externo ni problemas de CORS.
"""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import time
from typing import Dict, List, Optional
from urllib.parse import urlparse

import requests
from supabase import Client, create_client

DEFAULT_CODIGOS_POSTALES = ["08015"]

CP_PREFIX_TO_WAREHOUSE = {
    "08": "bcn1",  # Barcelona
    "28": "mad1",  # Madrid
    "46": "vlc1",  # Valencia
    "41": "svq1",  # Sevilla
    "29": "agp1",  # Málaga
    "03": "alc1",  # Alicante
    "48": "bio1",  # Bilbao
    "50": "zaz1",  # Zaragoza
}

MERCADONA_API_BASE = "https://tienda.mercadona.es/api/categories/"
CONSUM_SEARCH_API = "https://tienda.consum.es/api/rest/V1.0/catalog/product"
DIA_SEARCH_API = "https://www.dia.es/api/v1/search-back/search/reduced"
ALCAMPO_SEARCH_API = "https://www.compraonline.alcampo.es/api/v5/products/search"
CARREFOUR_SEARCH_API = "https://www.carrefour.es/search-api/query/v1/search"

REQUEST_TIMEOUT = 15
UPSERT_BATCH_SIZE = 200
SNAPSHOT_PATH = Path(__file__).resolve().parent / "data" / "precios-actualizados.json"

# Términos clave para enriquecer el catálogo en cadenas con API de búsqueda
SEARCH_QUERIES = [
    "Leche semidesnatada 1L Central Lechera Asturiana",
    "Leche semidesnatada 1L",
    "Oreo 220g",
    "Nutella 400g",
    "Coca-Cola 1.5L",
    "Aceite oliva virgen extra Carbonell 1L",
    "Aceite oliva virgen extra 1L",
    "Detergente Ariel",
    "Detergente lavadora",
    "Colgate 75ml",
    "Yogur natural",
    "Papel higienico 12 rollos",
    "Gel de ducha 750ml",
    "Espaguetis 500g",
    "Huevos camperos",
    "Pan de molde",
    "Arroz redondo 1kg",
    "Atun claro aceite oliva",
    "Cafe molido natural",
    "Agua mineral 1.5L",
]


def resolve_warehouse(cp: str) -> str:
    clean_cp = "".join(ch for ch in str(cp) if ch.isdigit())
    return CP_PREFIX_TO_WAREHOUSE.get(clean_cp[:2], "bcn1")


def validate_supabase_env() -> tuple[str, str]:
    url = (os.environ.get("SUPABASE_URL") or "").strip()
    key = (os.environ.get("SUPABASE_SERVICE_KEY") or "").strip()

    if not url:
        raise RuntimeError(
            "Falta la variable de entorno SUPABASE_URL. "
            "Configúrala en Settings → Secrets and variables → Actions."
        )
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or "." not in parsed.netloc:
        raise RuntimeError(
            f"SUPABASE_URL no es una URL válida ({url!r}). "
            "Debe tener el formato https://<proyecto>.supabase.co"
        )
    if not key:
        raise RuntimeError(
            "Falta la variable de entorno SUPABASE_SERVICE_KEY. "
            "Configúrala en Settings → Secrets and variables → Actions."
        )
    return url, key


def build_session() -> requests.Session:
    session = requests.Session()
    session.headers.update({
        "User-Agent": (
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "es-ES,es;q=0.9",
    })
    return session


def _safe_float(value) -> Optional[float]:
    if value is None:
        return None
    if isinstance(value, str):
        value = value.replace("€", "").replace(",", ".").strip()
    try:
        n = float(value)
        return round(n, 2) if n > 0 else None
    except (TypeError, ValueError):
        return None


def fetch_mercadona_products(
    cp: str,
    session: requests.Session,
    max_categories: Optional[int] = None,
) -> tuple[List[Dict], List[Dict]]:
    """Descarga el catálogo real de Mercadona. Devuelve (db_records, snapshot_items)."""
    wh = resolve_warehouse(cp)
    params = {"lang": "es", "wh": wh}

    resp = session.get(MERCADONA_API_BASE, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    tree = resp.json()

    leaf_ids: List[int] = []
    for cat in tree.get("results", []):
        for subcat in cat.get("categories", []):
            children = subcat.get("categories") or [subcat]
            for leaf in children:
                leaf_id = leaf.get("id")
                if leaf_id is not None:
                    leaf_ids.append(leaf_id)

    if max_categories is not None:
        leaf_ids = leaf_ids[:max_categories]

    now_iso = datetime.now(timezone.utc).isoformat()
    by_key: Dict[tuple[str, str, str], Dict] = {}
    snap_by_id: Dict[str, Dict] = {}

    for cat_id in leaf_ids:
        try:
            cat_resp = session.get(
                f"{MERCADONA_API_BASE}{cat_id}/",
                params=params,
                timeout=REQUEST_TIMEOUT,
            )
            cat_resp.raise_for_status()
            cat_data = cat_resp.json()
        except requests.RequestException as exc:
            print(f"[AVISO] Mercadona categoría {cat_id} (wh={wh}): {exc}", file=sys.stderr)
            continue

        for sub in cat_data.get("categories", []):
            for prod in sub.get("products", []):
                pi = prod.get("price_instructions") or {}
                precio = _safe_float(pi.get("unit_price"))
                if precio is None:
                    continue

                ean = str(prod.get("ean") or f"MERC-{prod.get('id')}").strip()
                nombre = str(prod.get("display_name") or "").strip()
                if not ean or not nombre:
                    continue

                unit_parts = [
                    str(prod.get("packaging") or "").strip(),
                    str(pi.get("unit_size") or "").strip(),
                    str(pi.get("size_format") or "").strip(),
                ]
                formato = " ".join(p for p in unit_parts if p).strip()
                slug = prod.get("slug") or ""
                prod_url = (
                    f"https://tienda.mercadona.es/product/{prod.get('id')}/{slug}"
                    if slug and prod.get("id")
                    else "https://tienda.mercadona.es/"
                )

                by_key[(ean, "Mercadona", cp)] = {
                    "ean": ean,
                    "producto": nombre,
                    "supermercado": "Mercadona",
                    "precio": precio,
                    "codigo_postal": cp,
                    "updated_at": now_iso,
                }
                snap_by_id[ean] = {
                    "c": "mercadona",
                    "n": nombre,
                    "p": precio,
                    "u": formato,
                    "e": ean if ean.isdigit() and len(ean) == 13 else "",
                    "url": prod_url,
                }

        time.sleep(0.08)

    return list(by_key.values()), list(snap_by_id.values())


def fetch_consum_products(cp: str, session: requests.Session) -> tuple[List[Dict], List[Dict]]:
    """Consulta la API pública de catálogo de Consum para términos clave."""
    now_iso = datetime.now(timezone.utc).isoformat()
    by_key: Dict[tuple[str, str, str], Dict] = {}
    snap_by_id: Dict[str, Dict] = {}

    for query in SEARCH_QUERIES:
        try:
            resp = session.get(
                CONSUM_SEARCH_API,
                params={"q": query, "limit": 20, "offset": 0, "showRecommendations": "false"},
                timeout=REQUEST_TIMEOUT,
            )
            if not resp.ok:
                continue
            data = resp.json()
        except Exception:
            continue

        for prod in data.get("products", []) or []:
            pdata = prod.get("productData") or {}
            nombre = str(pdata.get("name") or pdata.get("description") or "").strip()
            brand = str((pdata.get("brand") or {}).get("name") or "").strip()
            ean = str(prod.get("ean") or f"CONS-{prod.get('id') or prod.get('code')}").strip()
            prices = (prod.get("priceData") or {}).get("prices") or []
            precio = None
            for pr in prices:
                val = (pr.get("value") or {}).get("centAmount")
                precio = _safe_float(val)
                if precio is not None:
                    break
            if precio is None or not nombre:
                continue

            full_name = f"{brand} {nombre}".strip() if brand and brand.lower() not in nombre.lower() else nombre
            by_key[(ean, "Consum", cp)] = {
                "ean": ean,
                "producto": full_name,
                "supermercado": "Consum",
                "precio": precio,
                "codigo_postal": cp,
                "updated_at": now_iso,
            }
            snap_by_id[ean] = {
                "c": "consum",
                "n": full_name,
                "b": brand,
                "p": precio,
                "u": str(pdata.get("format") or "").strip(),
                "e": ean if ean.isdigit() and len(ean) == 13 else "",
                "url": pdata.get("url") or "https://tienda.consum.es/",
            }
        time.sleep(0.1)

    return list(by_key.values()), list(snap_by_id.values())


def fetch_dia_products(cp: str, session: requests.Session) -> tuple[List[Dict], List[Dict]]:
    """Consulta la API de búsqueda de Dia para términos clave."""
    now_iso = datetime.now(timezone.utc).isoformat()
    by_key: Dict[tuple[str, str, str], Dict] = {}
    snap_by_id: Dict[str, Dict] = {}

    for query in SEARCH_QUERIES:
        try:
            resp = session.get(
                DIA_SEARCH_API,
                params={"q": query, "page": 1},
                timeout=REQUEST_TIMEOUT,
            )
            if not resp.ok:
                continue
            data = resp.json()
        except Exception:
            continue

        items = data.get("search_items") or data.get("products") or []
        for prod in items:
            nombre = str(prod.get("display_name") or prod.get("name") or "").strip()
            prices = prod.get("prices") or {}
            precio = _safe_float(prices.get("price") or prod.get("price"))
            if precio is None or not nombre:
                continue

            sku = str(prod.get("object_id") or prod.get("sku_id") or prod.get("id") or "").strip()
            ean = str(prod.get("ean") or f"DIA-{sku}").strip()
            brand = str(prod.get("brand") or "").strip()
            rel_url = str(prod.get("url") or "").strip()
            prod_url = f"https://www.dia.es{rel_url}" if rel_url.startswith("/") else (rel_url or "https://www.dia.es/")

            by_key[(ean, "Dia", cp)] = {
                "ean": ean,
                "producto": nombre,
                "supermercado": "Dia",
                "precio": precio,
                "codigo_postal": cp,
                "updated_at": now_iso,
            }
            snap_by_id[ean] = {
                "c": "dia",
                "n": nombre,
                "b": brand,
                "p": precio,
                "u": str(prices.get("measure_unit") or "").strip(),
                "e": ean if ean.isdigit() and len(ean) == 13 else "",
                "url": prod_url,
            }
        time.sleep(0.1)

    return list(by_key.values()), list(snap_by_id.values())


def fetch_alcampo_products(cp: str, session: requests.Session) -> tuple[List[Dict], List[Dict]]:
    """Consulta la API de búsqueda de Alcampo para términos clave."""
    now_iso = datetime.now(timezone.utc).isoformat()
    by_key: Dict[tuple[str, str, str], Dict] = {}
    snap_by_id: Dict[str, Dict] = {}

    for query in SEARCH_QUERIES:
        try:
            resp = session.get(
                ALCAMPO_SEARCH_API,
                params={"term": query, "offset": 0, "limit": 20},
                timeout=REQUEST_TIMEOUT,
            )
            if not resp.ok:
                continue
            data = resp.json()
        except Exception:
            continue

        entities = (data.get("entities") or {}).get("product") or {}
        products = list(entities.values()) if isinstance(entities, dict) else (data.get("products") or [])
        for prod in products:
            nombre = str(prod.get("name") or "").strip()
            price_obj = prod.get("price") or {}
            precio = _safe_float((price_obj.get("current") or {}).get("amount") if isinstance(price_obj, dict) else price_obj)
            if precio is None or not nombre:
                continue

            pid = str(prod.get("productId") or prod.get("retailerProductId") or prod.get("id") or "").strip()
            ean = str(prod.get("ean") or f"ALC-{pid}").strip()
            brand = str(prod.get("brand") or "").strip()
            size = prod.get("size") or {}
            formato = str(size.get("value") or "") if isinstance(size, dict) else str(size or "")

            by_key[(ean, "Alcampo", cp)] = {
                "ean": ean,
                "producto": nombre,
                "supermercado": "Alcampo",
                "precio": precio,
                "codigo_postal": cp,
                "updated_at": now_iso,
            }
            snap_by_id[ean] = {
                "c": "alcampo",
                "n": nombre,
                "b": brand,
                "p": precio,
                "u": formato.strip(),
                "e": ean if ean.isdigit() and len(ean) == 13 else "",
                "url": f"https://www.compraonline.alcampo.es/products/{pid}" if pid else "https://www.compraonline.alcampo.es/",
            }
        time.sleep(0.1)

    return list(by_key.values()), list(snap_by_id.values())


def fetch_carrefour_products(cp: str, session: requests.Session) -> tuple[List[Dict], List[Dict]]:
    """Intenta consultar la API de búsqueda de Carrefour (puede estar protegida por Akamai)."""
    now_iso = datetime.now(timezone.utc).isoformat()
    by_key: Dict[tuple[str, str, str], Dict] = {}
    snap_by_id: Dict[str, Dict] = {}

    for query in SEARCH_QUERIES[:10]:
        try:
            resp = session.get(
                CARREFOUR_SEARCH_API,
                params={"query": query, "scope": "desktop", "lang": "es", "rows": 12, "start": 0, "origin": "default"},
                timeout=REQUEST_TIMEOUT,
            )
            if not resp.ok:
                break
            data = resp.json()
        except Exception:
            break

        docs = ((data.get("content") or {}).get("docs")) or []
        for prod in docs:
            nombre = str(prod.get("display_name") or "").strip()
            precio = _safe_float(prod.get("active_price") or prod.get("app_price"))
            if precio is None or not nombre:
                continue

            ean = str(prod.get("ean13") or f"CRF-{prod.get('product_id')}").strip()
            brand = str(prod.get("brand") or "").strip()
            rel_url = str(prod.get("url") or "").strip()
            prod_url = f"https://www.carrefour.es{rel_url}" if rel_url.startswith("/") else (rel_url or "https://www.carrefour.es/")

            by_key[(ean, "Carrefour", cp)] = {
                "ean": ean,
                "producto": nombre,
                "supermercado": "Carrefour",
                "precio": precio,
                "codigo_postal": cp,
                "updated_at": now_iso,
            }
            snap_by_id[ean] = {
                "c": "carrefour",
                "n": nombre,
                "b": brand,
                "p": precio,
                "u": "",
                "e": ean if ean.isdigit() and len(ean) == 13 else "",
                "url": prod_url,
            }
        time.sleep(0.1)

    return list(by_key.values()), list(snap_by_id.values())


def upsert_prices(supabase: Client, records: List[Dict]) -> int:
    """Inserta o actualiza los registros en lotes usando on_conflict compuesto."""
    total = 0
    include_updated_at = True
    use_composite_conflict = True

    for i in range(0, len(records), UPSERT_BATCH_SIZE):
        batch = records[i : i + UPSERT_BATCH_SIZE]
        while True:
            payload = (
                batch
                if include_updated_at
                else [{k: v for k, v in r.items() if k != "updated_at"} for r in batch]
            )
            try:
                if use_composite_conflict:
                    supabase.table("precios_supermercados").upsert(
                        payload,
                        on_conflict="ean,supermercado,codigo_postal",
                    ).execute()
                else:
                    supabase.table("precios_supermercados").upsert(payload).execute()
                break
            except Exception as exc:
                msg = str(exc)
                if include_updated_at and "updated_at" in msg:
                    print(
                        "[AVISO] La tabla precios_supermercados no tiene columna updated_at; reintentando sin ella.",
                        file=sys.stderr,
                    )
                    include_updated_at = False
                    continue
                if use_composite_conflict and ("42P10" in msg or "ON CONFLICT" in msg or "unique" in msg.lower()):
                    print(
                        "[AVISO] Falta índice único (ean, supermercado, codigo_postal); reintentando upsert estándar.",
                        file=sys.stderr,
                    )
                    use_composite_conflict = False
                    continue
                raise
        total += len(batch)
    return total


def write_snapshot(snapshot_items: List[Dict], chains_ok: List[str], cp: str) -> None:
    """Escribe data/precios-actualizados.json para consumo directo de la web en GitHub Pages."""
    SNAPSHOT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "postalCode": cp,
        "chains": sorted(set(chains_ok)),
        "count": len(snapshot_items),
        "items": snapshot_items,
    }
    SNAPSHOT_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"[OK] Snapshot guardado en {SNAPSHOT_PATH} ({len(snapshot_items)} productos, cadenas: {payload['chains']}).")


def actualizar_precios_cp(
    cp: str,
    supabase: Optional[Client],
    dry_run: bool = False,
    max_categories: Optional[int] = None,
    write_json: bool = True,
) -> int:
    session = build_session()
    all_db_records: List[Dict] = []
    all_snap_items: List[Dict] = []
    chains_ok: List[str] = []

    fetchers = [
        ("mercadona", lambda: fetch_mercadona_products(cp, session=session, max_categories=max_categories)),
        ("consum", lambda: fetch_consum_products(cp, session=session)),
        ("dia", lambda: fetch_dia_products(cp, session=session)),
        ("alcampo", lambda: fetch_alcampo_products(cp, session=session)),
        ("carrefour", lambda: fetch_carrefour_products(cp, session=session)),
    ]

    for chain_id, fn in fetchers:
        try:
            db_recs, snap_recs = fn()
            if db_recs:
                all_db_records.extend(db_recs)
                all_snap_items.extend(snap_recs)
                chains_ok.append(chain_id)
                print(f"[OK] {chain_id}: {len(db_recs)} productos obtenidos.")
            else:
                print(f"[AVISO] {chain_id}: 0 productos obtenidos (API sin resultados o bloqueada).", file=sys.stderr)
        except Exception as exc:
            print(f"[AVISO] {chain_id}: error consultando API ({exc}); continuando con el resto.", file=sys.stderr)

    if write_json and all_snap_items:
        write_snapshot(all_snap_items, chains_ok, cp)

    if not all_db_records:
        print(f"[AVISO] No se obtuvieron productos para CP {cp}.")
        return 0

    if dry_run or supabase is None:
        print(f"[DRY-RUN] CP {cp}: {len(all_db_records)} productos totales listos para Supabase.")
        return len(all_db_records)

    updated = upsert_prices(supabase, all_db_records)
    print(f"[OK] CP {cp}: {updated} precios actualizados en Supabase ({', '.join(chains_ok)}).")
    return updated


def main() -> int:
    parser = argparse.ArgumentParser(description="Actualizador diario de precios de supermercados")
    parser.add_argument("--dry-run", action="store_true", help="Consulta precios sin escribir en Supabase")
    parser.add_argument("--max-categories", type=int, default=None, help="Limita el nº de categorías de Mercadona")
    args = parser.parse_args()

    raw_cps = os.environ.get("CODIGOS_POSTALES", "")
    codigos_postales = [c.strip() for c in raw_cps.split(",") if c.strip()] or DEFAULT_CODIGOS_POSTALES

    supabase: Optional[Client] = None
    if not args.dry_run:
        try:
            url, key = validate_supabase_env()
            supabase = create_client(url, key)
        except Exception as exc:
            print(f"[ERROR] Configuración de Supabase inválida: {exc}", file=sys.stderr)
            return 1

    total_updated = 0
    for idx, cp in enumerate(codigos_postales):
        try:
            total_updated += actualizar_precios_cp(
                cp,
                supabase=supabase,
                dry_run=args.dry_run,
                max_categories=args.max_categories,
                write_json=(idx == 0),
            )
        except Exception as exc:
            print(f"[ERROR] Fallo actualizando CP {cp}: {exc}", file=sys.stderr)
            return 1

    print(f"Proceso finalizado. Total registros procesados: {total_updated}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
