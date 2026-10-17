#!/usr/bin/env python3
# ============================================================
# CestaViva · server.py
# Servidor estático con cabeceras anti-caché.
#
# Por qué existe: python -m http.server no envía Cache-Control,
# y los navegadores/proxies pueden servir versiones antiguas de
# CSS/JS desde caché (provocó que se viera un pop-up ya corregido).
# Este servidor fuerza a recargar SIEMPRE el contenido fresco.
#
# Uso:  python3 server.py [puerto]     (por defecto 8080)
# ============================================================

import http.server
import os
import socketserver
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    """SimpleHTTPRequestHandler + cabeceras que impiden cualquier caché."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stdout.write('%s - %s\n' % (self.address_string(), fmt % args))
        sys.stdout.flush()


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == '__main__':
    with Server(('0.0.0.0', PORT), NoCacheHandler) as httpd:
        print('CestaViva sirviendo en http://0.0.0.0:%d (sin cache) · raiz: %s' % (PORT, ROOT))
        httpd.serve_forever()
