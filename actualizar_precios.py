import os
import requests
from supabase import create_client, Client

# Conectar con Supabase usando las credenciales guardadas en GitHub
SUPABASE_URL = os.environ.get("SUPABASE_URL")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_KEY")
supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

# Lista de códigos postales que quieres auditar
CODIGOS_POSTALES = ["08015"]

def actualizar_precios_mercadona(cp):
    # La API pública de Mercadona responde directamente con el código postal
    headers = {"User-Agent": "TopCestaApp/1.0"}
    
    # 1. Obtenemos las categorías de la tienda asignada a ese CP
    # (Por ejemplo, consultando la categoría de lácteos o buscando por término)
    url = f"https://tienda.mercadona.es/api/categories/?lang=es&wh=bcn1" # bcn1 o endpoint por CP
    
    # Supongamos que extraemos un producto de prueba
    # Aquí puedes iterar por tus EANs o productos clave
    datos_producto = {
        "ean": "8480000150005",
        "producto": "Leche Entera Hacendado 1L",
        "supermercado": "Mercadona",
        "precio": 0.96,
        "codigo_postal": cp
    }
    
    # Guardar o actualizar en Supabase (hace un 'upsert' por EAN y supermercado)
    supabase.table("precios_supermercados").upsert(datos_producto).execute()
    print(f"Actualizado: {datos_producto['producto']} a {datos_producto['precio']}€")

if __name__ == "__main__":
    for cp in CODIGOS_POSTALES:
        actualizar_precios_mercadona(cp)
