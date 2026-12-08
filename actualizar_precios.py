#!/usr/bin/env python3
"""Actualizador diario de precios para TopCesta / CestaViva.

Consulta la API pública de Mercadona por código postal/almacén y actualiza
la tabla `precios_supermercados` en Supabase usando upsert por clave compuesta
(ean, supermercado, codigo_postal).
"""

import argparse
from datetime import datetime, timezone
import os
import sys
import time
from typing import Dict, List, Optional
from urllib.parse import urlparse

import requests
from supabase import Client, create_client

# Lista de códigos postales a auditar (configurable vía env CODIGOS_POSTALES="08015,28001")
DEFAULT_CODIGOS_POSTALES = ["08015"]

# Mapeo de prefijo de provincia / CP a almacén online de Mercadona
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
REQUEST_TIMEOUT = 15
UPSERT_BATCH_SIZE = 200


def resolve_warehouse(cp: str) -> str:
    """Devuelve el código de almacén de Mercadona para un código postal español."""
    clean_cp = "".join(ch for ch in str(cp) if ch.isdigit())
    return CP_PREFIX_TO_WAREHOUSE.get(clean_cp[:2], "bcn1")


def validate_supabase_env() -> tuple[str, str]:
    """Valida SUPABASE_URL y SUPABASE_SERVICE_KEY antes de intentar conectar."""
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
        "User-Agent": "TopCestaApp/1.0 (+https://github.com/iabarcelona2025/topcesta)",
        "Accept": "application/json",
    })
    return session


def fetch_mercadona_products(
    cp: str,
    session: requests.Session,
    max_categories: Optional[int] = None,
) -> List[Dict]:
    """Descarga el catálogo real de Mercadona para el almacén asignado al CP."""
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
            print(f"[AVISO] Error consultando categoría {cat_id} (wh={wh}): {exc}", file=sys.stderr)
            continue

        for sub in cat_data.get("categories", []):
            for prod in sub.get("products", []):
                pi = prod.get("price_instructions") or {}
                raw_price = pi.get("unit_price")
                try:
                    precio = float(raw_price)
                except (TypeError, ValueError):
                    continue
                if precio <= 0:
                    continue

                # Usar EAN si la API lo incluye; si no, identificador estable de Mercadona
                ean = str(prod.get("ean") or f"MERC-{prod.get('id')}").strip()
                nombre = str(prod.get("display_name") or "").strip()
                if not ean or not nombre:
                    continue

                record = {
                    "ean": ean,
                    "producto": nombre,
                    "supermercado": "Mercadona",
                    "precio": round(precio, 2),
                    "codigo_postal": cp,
                    "updated_at": now_iso,
                }
                by_key[(ean, "Mercadona", cp)] = record

        # Pequeña pausa cortés para no saturar la API pública
        time.sleep(0.1)

    return list(by_key.values())


def upsert_prices(supabase: Client, records: List[Dict]) -> int:
    """Inserta o actualiza los registros en lotes usando on_conflict compuesto.

    Si la tabla aún no tiene la columna `updated_at` o el índice único compuesto
    `(ean, supermercado, codigo_postal)`, degrada con aviso en lugar de fallar.
    """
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


def actualizar_precios_mercadona(
    cp: str,
    supabase: Optional[Client],
    dry_run: bool = False,
    max_categories: Optional[int] = None,
) -> int:
    session = build_session()
    records = fetch_mercadona_products(cp, session=session, max_categories=max_categories)
    if not records:
        print(f"[AVISO] No se obtuvieron productos de Mercadona para CP {cp}.")
        return 0

    if dry_run or supabase is None:
        print(f"[DRY-RUN] CP {cp}: {len(records)} productos obtenidos de Mercadona. Ejemplo: {records[0]}")
        return len(records)

    updated = upsert_prices(supabase, records)
    print(f"[OK] CP {cp}: {updated} precios actualizados en Supabase (Mercadona).")
    return updated


def main() -> int:
    parser = argparse.ArgumentParser(description="Actualizador de precios de supermercados")
    parser.add_argument("--dry-run", action="store_true", help="Consulta precios sin escribir en Supabase")
    parser.add_argument("--max-categories", type=int, default=None, help="Limita el nº de categorías a consultar")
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
    for cp in codigos_postales:
        try:
            total_updated += actualizar_precios_mercadona(
                cp,
                supabase=supabase,
                dry_run=args.dry_run,
                max_categories=args.max_categories,
            )
        except Exception as exc:
            print(f"[ERROR] Fallo actualizando CP {cp}: {exc}", file=sys.stderr)
            return 1

    print(f"Proceso finalizado. Total registros procesados: {total_updated}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
