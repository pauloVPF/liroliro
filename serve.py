#!/usr/bin/env python3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import webbrowser, threading, sys
ROOT = Path(__file__).resolve().parent
PORT = 8767
ASSETS = {'/': ('index.html', 'text/html; charset=utf-8'), '/index.html': ('index.html', 'text/html; charset=utf-8'), '/style.css': ('style.css','text/css; charset=utf-8'), '/app.js': ('app.js','application/javascript; charset=utf-8'), '/lastro.js': ('lastro.js','application/javascript; charset=utf-8'), '/xlsx.js': ('xlsx.js','application/javascript; charset=utf-8')}
ASSETS.update({f'/{name}': (name, 'application/javascript; charset=utf-8') for name in ('cloud-config.js','cloud-core.js','cloud-ui.js')})
ASSETS.update({f'/{name}': (name, 'image/png') for name in ('logo-slime.png','favicon-32.png','apple-touch-icon.png')})
CSP = "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https://qdmwgccjtfwnmlqstoon.supabase.co; frame-src https://challenges.cloudflare.com; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; worker-src 'none'"
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get('Host') != f'127.0.0.1:{PORT}':
            self.send_error(403); return
        entry = ASSETS.get(self.path.split('?', 1)[0])
        if not entry: self.send_error(404); return
        body = (ROOT / entry[0]).read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', entry[1]); self.send_header('Content-Length', str(len(body)))
        self.send_header('Content-Security-Policy', CSP)
        self.send_header('X-Content-Type-Options', 'nosniff'); self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'no-referrer'); self.send_header('Cache-Control', 'no-cache')
        self.send_header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
        self.end_headers(); self.wfile.write(body)
    def log_message(self, format, *args): pass
if __name__ == '__main__':
    try: server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    except OSError as exc: sys.exit(f'Não foi possível abrir a porta {PORT}: {exc}')
    url = f'http://127.0.0.1:{PORT}/'
    print(f'liroliro disponível em {url}\nPressione Ctrl+C para encerrar.', flush=True)
    if '--no-browser' not in sys.argv: threading.Timer(.3, lambda: webbrowser.open(url)).start()
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally: server.server_close()
