#!/usr/bin/env python3
"""Actualizador diario de precios para TopCesta / CestaViva.

1. Descarga el catálogo completo de Mercadona vía su API pública.
2. Consulta precios reales en Consum, Dia, Alcampo, Aldi, Lidl y Carrefour
   en paralelo usando `supermercapy` (clientes tipados para sus APIs públicas),
   con degradación segura si alguna cadena bloquea IPs de datacenter.
3. Actualiza la tabla `precios_supermercados` en Supabase mediante upsert compuesto.
4. Genera `data/precios-actualizados.json` para que la web en GitHub Pages muestre
   precios reales actualizados de todas las cadenas conectadas.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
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

try:
    from supermercapy import (
        Alcampo,
        Aldi,
        Capability,
        Carrefour,
        Consum,
        Dia,
        Lidl,
    )
    HAS_SUPERMERCAPY = True
except Exception:
    HAS_SUPERMERCAPY = False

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
REQUEST_TIMEOUT = 15
UPSERT_BATCH_SIZE = 200
SNAPSHOT_PATH = Path(__file__).resolve().parent / "data" / "precios-actualizados.json"

# Términos clave para construir un catálogo rico y comparable en todas las cadenas
SEARCH_QUERIES = [
    "Leche semidesnatada 1L",
    "Central Lechera Asturiana",
    "Oreo 220g",
    "Nutella 400g",
    "Coca-Cola 1.5L",
    "Aceite oliva virgen extra",
    "Aceite oliva Carbonell",
    "Aceite oliva Hojiblanca",
    "Detergente Ariel",
    "Detergente lavadora",
    "Colgate 75ml",
    "Yogur natural",
    "Papel higienico 12 rollos",
    "Gel de ducha 750ml",
    "Espaguetis 500g",
    "ColaCao",
    "Huevos camperos",
    "Pan de molde",
    "Arroz redondo 1kg",
    "Atun claro aceite oliva",
    "Cafe molido natural",
    "Agua mineral 1.5L",
    "Tomate frito",
    "Mantequilla",
    "Queso semicurado",
    "Jamon cocido",
    "Pechuga de pollo",
    "Cerveza lata",
    "Galletas Maria",
    "Azucar blanco 1kg",
    "Harina de trigo 1kg",
    "Lentejas",
    "Patatas fritas",
    "Zumo de naranja",
    "Suavizante ropa",
]

CHAIN_LABELS = {
    "mercadona": "Mercadona",
    "consum": "Consum",
    "dia": "Dia",
    "alcampo": "Alcampo",
    "aldi": "Aldi",
    "lidl": "Lidl",
    "carrefour": "Carrefour",
}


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
    """Descarga el catálogo real completo de Mercadona."""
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

        time.sleep(0.06)

    return list(by_key.values()), list(snap_by_id.values())


def fetch_via_supermercapy(chain_id: str, client_cls, cp: str) -> tuple[List[Dict], List[Dict]]:
    """Consulta una cadena usando su cliente tipado de supermercapy."""
    label = CHAIN_LABELS[chain_id]
    prefix = chain_id[:4].upper()
    now_iso = datetime.now(timezone.utc).isoformat()
    by_key: Dict[tuple[str, str, str], Dict] = {}
    snap_by_id: Dict[str, Dict] = {}

    # Instanciar cliente enlazado al código postal si la cadena lo soporta
    client = None
    try:
        if client_cls.supports(Capability.POSTAL_CODE):
            try:
                client = client_cls.from_postal_code(cp)
            except Exception:
                client = client_cls()
        else:
            client = client_cls()
    except Exception as exc:
        print(f"[AVISO] {chain_id}: no se pudo inicializar cliente ({exc})", file=sys.stderr)
        return [], []

    consecutive_errors = 0
    with client:
        for query in SEARCH_QUERIES:
            try:
                page = client.search_products(query, page_size=20)
                consecutive_errors = 0
            except Exception as exc:
                consecutive_errors += 1
                if consecutive_errors >= 3:
                    print(f"[AVISO] {chain_id}: abortando tras 3 errores seguidos ({exc})", file=sys.stderr)
                    break
                continue

            for prod in getattr(page, "products", ()) or ():
                precio = _safe_float(getattr(getattr(prod, "price", None), "amount", None))
                nombre = str(getattr(prod, "name", "") or "").strip()
                if precio is None or not nombre:
                    continue

                brand = str(getattr(prod, "brand", "") or "").strip()
                raw_ean = str(getattr(prod, "ean", "") or "").strip()
                pid = str(getattr(prod, "id", "") or "").strip()
                ean = raw_ean if raw_ean else f"{prefix}-{pid}"
                if not ean:
                    continue

                formato = str(getattr(prod, "pack_size_text", "") or "").strip()
                prod_url = str(getattr(prod, "url", "") or "").strip()

                by_key[(ean, label, cp)] = {
                    "ean": ean,
                    "producto": nombre,
                    "supermercado": label,
                    "precio": precio,
                    "codigo_postal": cp,
                    "updated_at": now_iso,
                }
                snap_by_id[ean] = {
                    "c": chain_id,
                    "n": nombre,
                    "b": brand,
                    "p": precio,
                    "u": formato,
                    "e": raw_ean if raw_ean.isdigit() and len(raw_ean) == 13 else "",
                    "url": prod_url,
                }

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
                    include_updated_at = False
                    continue
                if use_composite_conflict and ("42P10" in msg or "ON CONFLICT" in msg or "unique" in msg.lower()):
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
    all_db_records: List[Dict] = []
    all_snap_items: List[Dict] = []
    chains_ok: List[str] = []

    tasks = [
        ("mercadona", lambda: fetch_mercadona_products(cp, session=build_session(), max_categories=max_categories)),
    ]
    if HAS_SUPERMERCAPY:
        for cid, cls in [
            ("consum", Consum),
            ("dia", Dia),
            ("alcampo", Alcampo),
            ("aldi", Aldi),
            ("lidl", Lidl),
            ("carrefour", Carrefour),
        ]:
            tasks.append((cid, lambda c=cid, k=cls: fetch_via_supermercapy(c, k, cp)))
    else:
        print("[AVISO] supermercapy no está instalado; solo se consultará Mercadona.", file=sys.stderr)

    with ThreadPoolExecutor(max_workers=len(tasks)) as pool:
        future_map = {pool.submit(fn): cid for cid, fn in tasks}
        for fut in as_completed(future_map):
            cid = future_map[fut]
            try:
                db_recs, snap_recs = fut.result()
                if db_recs:
                    all_db_records.extend(db_recs)
                    all_snap_items.extend(snap_recs)
                    chains_ok.append(cid)
                    print(f"[OK] {cid}: {len(db_recs)} productos obtenidos.")
                else:
                    print(f"[AVISO] {cid}: 0 productos obtenidos.", file=sys.stderr)
            except Exception as exc:
                print(f"[AVISO] {cid}: error consultando API ({exc}); continuando.", file=sys.stderr)

    if write_json and all_snap_items:
        write_snapshot(all_snap_items, chains_ok, cp)

    if not all_db_records:
        print(f"[AVISO] No se obtuvieron productos para CP {cp}.")
        return 0

    if dry_run or supabase is None:
        print(f"[DRY-RUN] CP {cp}: {len(all_db_records)} productos totales listos para Supabase.")
        return len(all_db_records)

    updated = upsert_prices(supabase, all_db_records)
    print(f"[OK] CP {cp}: {updated} precios actualizados en Supabase ({', '.join(sorted(chains_ok))}).")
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
