#!/usr/bin/env python3
"""
YT Downloader Pro - HTTP Server
localhost:8080 でサービスを提供する
"""

import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

# ============================================================
# パス設定
# ============================================================
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(SCRIPT_DIR, 'web')
LIST_FILE = os.path.join(SCRIPT_DIR, 'list.txt')
CONFIG_FILE = os.path.join(SCRIPT_DIR, 'config.json')
DOWNLOADS_DIR = os.path.join(SCRIPT_DIR, 'downloads')

MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.js':   'application/javascript; charset=utf-8',
    '.json': 'application/json',
    '.png':  'image/png',
    '.jpg':  'image/jpeg',
    '.svg':  'image/svg+xml',
    '.ico':  'image/x-icon',
}

# ============================================================
# グローバル状態
# ============================================================
download_progress = {}   # {url: {title, status, percent, speed, eta}}
download_lock = threading.Lock()

sse_clients: list['SSEClient'] = []
sse_lock = threading.Lock()

_httpd: ThreadingHTTPServer = None

# ANSI カラー
_R  = '\033[0m'
_B  = '\033[1m'
_DIM = '\033[2m'
_CYAN = '\033[96m'
_GREEN = '\033[92m'
_YELLOW = '\033[93m'
_RED = '\033[91m'
_GRAY = '\033[90m'


class SSEClient:
    def __init__(self):
        self.q: queue.Queue = queue.Queue()

    def put(self, data: dict):
        self.q.put(data)


def broadcast(data: dict):
    with sse_lock:
        dead = []
        for c in sse_clients:
            try:
                c.put(data)
            except Exception:
                dead.append(c)
        for c in dead:
            sse_clients.remove(c)


# ============================================================
# yt-dlp ユーティリティ
# ============================================================
def get_video_url(entry: dict) -> str:
    if entry.get('webpage_url'):
        return entry['webpage_url']
    url = entry.get('url', '')
    if url.startswith('http'):
        return url
    if url.startswith('/watch') or url.startswith('/shorts'):
        return 'https://www.youtube.com' + url
    vid = entry.get('id', '')
    if vid:
        return f'https://www.youtube.com/watch?v={vid}'
    return url


def build_format_args(config: dict) -> list:
    fmt = config.get('format', {})
    container = fmt.get('container', 'mp4')
    quality = fmt.get('quality', '1080p')

    if quality == '音声のみ':
        return ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3']

    height_map = {'4K': 2160, '1080p': 1080, '720p': 720, '480p': 480}
    h = height_map.get(quality, 1080)
    return [
        '-f', f'bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<={h}]+bestaudio/best[height<={h}]',
        '--merge-output-format', container,
    ]


# ============================================================
# ダウンロード実行スレッド
# ============================================================
def run_downloads(config: dict, videos: list):
    structure = config.get('structure', {})
    root = structure.get('root', 'downloads')
    assignments = structure.get('assignments', {})
    root_path = os.path.join(SCRIPT_DIR, root)
    fmt_args = build_format_args(config)

    for v in videos:
        url = v['url']
        folder = assignments.get(url, '')
        # ネストフォルダ対応: 'Music/Rock' → os.path.join(root_path, 'Music', 'Rock')
        if folder:
            folder_parts = folder.split('/')
            out_dir = os.path.join(root_path, *folder_parts)
        else:
            out_dir = root_path
        os.makedirs(out_dir, exist_ok=True)
        out_tmpl = os.path.join(out_dir, '%(title)s.%(ext)s')

        with download_lock:
            download_progress[url]['status'] = 'downloading'
        broadcast({'type': 'progress', 'url': url, 'status': 'downloading', 'percent': 0})

        cmd = ['yt-dlp', '--no-playlist', '--newline'] + fmt_args + ['-o', out_tmpl, url]

        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding='utf-8',
                errors='replace',
            )

            for line in proc.stdout:
                line = line.strip()
                # [download]  45.3% of 100.00MiB at 2.50MiB/s ETA 00:30
                m = re.search(
                    r'\[download\]\s+([\d.]+)%.*?at\s+([\S]+).*?ETA\s+(\S+)',
                    line
                )
                if m:
                    percent = float(m.group(1))
                    speed = m.group(2)
                    eta = m.group(3)
                    with download_lock:
                        download_progress[url].update(
                            percent=percent, speed=speed, eta=eta
                        )
                    broadcast({
                        'type': 'progress',
                        'url': url,
                        'status': 'downloading',
                        'percent': percent,
                        'speed': speed,
                        'eta': eta,
                    })

            proc.wait()

            if proc.returncode == 0:
                with download_lock:
                    download_progress[url].update(status='done', percent=100)
                broadcast({'type': 'progress', 'url': url, 'status': 'done', 'percent': 100})
            else:
                with download_lock:
                    download_progress[url]['status'] = 'error'
                broadcast({'type': 'progress', 'url': url, 'status': 'error'})

        except Exception as e:
            with download_lock:
                download_progress[url]['status'] = 'error'
            broadcast({'type': 'progress', 'url': url, 'status': 'error', 'error': str(e)})

    broadcast({'type': 'complete'})


# ============================================================
# HTTPハンドラ
# ============================================================
class Handler(BaseHTTPRequestHandler):

    def log_message(self, fmt, *args):
        msg = fmt % args
        # API リクエストのみ表示
        if '/api/' not in msg:
            return
        # ステータスコードで色分け
        code = str(args[1]) if len(args) > 1 else ''
        color = _GREEN if code.startswith('2') else (_YELLOW if code.startswith('3') else _RED)
        print(f'  {_GRAY}[{time.strftime("%H:%M:%S")}]{_R} {msg.split()[0]} {_CYAN}{msg.split()[1]}{_R}  {color}{code}{_R}')

    # ---------- ヘルパー ----------

    def cors_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')

    def send_json(self, data: dict, status: int = 200):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get('Content-Length', 0))
        return json.loads(self.rfile.read(length))

    # ---------- OPTIONS ----------

    def do_OPTIONS(self):
        self.send_response(200)
        self.cors_headers()
        self.end_headers()

    # ---------- GET ----------

    def do_GET(self):
        path = urlparse(self.path).path

        if path == '/api/progress':
            self._sse()
            return

        if path == '/':
            path = '/index.html'

        file_path = os.path.normpath(os.path.join(WEB_DIR, path.lstrip('/')))
        # パストラバーサル対策
        if not file_path.startswith(WEB_DIR):
            self.send_response(403)
            self.end_headers()
            return

        if os.path.isfile(file_path):
            ext = os.path.splitext(file_path)[1].lower()
            mime = MIME_TYPES.get(ext, 'application/octet-stream')
            with open(file_path, 'rb') as f:
                content = f.read()
            self.send_response(200)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(content)))
            self.end_headers()
            self.wfile.write(content)
        else:
            self.send_response(404)
            self.end_headers()

    # ---------- POST ----------

    def do_POST(self):
        path = urlparse(self.path).path
        handlers = {
            '/api/fetch':    self._fetch,
            '/api/config':   self._config,
            '/api/start':    self._start,
            '/api/shutdown': self._shutdown,
        }
        handler = handlers.get(path)
        if handler:
            handler()
        else:
            self.send_json({'error': 'Not found'}, 404)

    # ---------- SSE ----------

    def _sse(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'keep-alive')
        self.cors_headers()
        self.end_headers()

        client = SSEClient()
        with sse_lock:
            sse_clients.append(client)

        # 現在の進捗を即座に送信
        with download_lock:
            state = dict(download_progress)
        self._write_sse({'type': 'state', 'progress': state})

        try:
            while True:
                try:
                    data = client.q.get(timeout=15)
                    self._write_sse(data)
                except queue.Empty:
                    # Keep-alive ハートビート
                    self.wfile.write(b': ping\n\n')
                    self.wfile.flush()
        except Exception:
            pass
        finally:
            with sse_lock:
                if client in sse_clients:
                    sse_clients.remove(client)

    def _write_sse(self, data: dict):
        msg = f'data: {json.dumps(data, ensure_ascii=False)}\n\n'.encode('utf-8')
        self.wfile.write(msg)
        self.wfile.flush()

    # ---------- /api/fetch ----------

    def _fetch(self):
        try:
            body = self.read_json()
            url = body.get('url', '').strip()
            if not url:
                self.send_json({'error': 'URL を入力してください'}, 400)
                return

            cmd = ['yt-dlp', '--flat-playlist', '-J', '--no-warnings', url]
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                encoding='utf-8',
                errors='replace',
                timeout=90,
            )

            if result.returncode != 0:
                err = result.stderr.strip() or '動画情報の取得に失敗しました'
                self.send_json({'error': err}, 500)
                return

            data = json.loads(result.stdout)
            videos = []

            if data.get('_type') == 'playlist':
                for entry in (data.get('entries') or []):
                    if not entry:
                        continue
                    videos.append({
                        'id':        entry.get('id', ''),
                        'url':       get_video_url(entry),
                        'title':     entry.get('title') or entry.get('id', 'Unknown'),
                        'thumbnail': entry.get('thumbnail', ''),
                        'duration':  entry.get('duration') or 0,
                    })
            else:
                videos.append({
                    'id':        data.get('id', ''),
                    'url':       data.get('webpage_url') or url,
                    'title':     data.get('title', 'Unknown'),
                    'thumbnail': data.get('thumbnail', ''),
                    'duration':  data.get('duration') or 0,
                })

            # list.txt 生成
            with open(LIST_FILE, 'w', encoding='utf-8') as f:
                for v in videos:
                    f.write(f"{v['url']}\t{v['title']}\n")

            self.send_json({'videos': videos})

        except subprocess.TimeoutExpired:
            self.send_json({'error': '取得がタイムアウトしました (90秒)'}, 500)
        except json.JSONDecodeError as e:
            self.send_json({'error': f'レスポンスのパースに失敗: {e}'}, 500)
        except Exception as e:
            self.send_json({'error': str(e)}, 500)

    # ---------- /api/config ----------

    def _config(self):
        try:
            config = self.read_json()
            with open(CONFIG_FILE, 'w', encoding='utf-8') as f:
                json.dump(config, f, ensure_ascii=False, indent=2)

            # フォルダ生成（ネストフォルダ対応）
            root = config.get('structure', {}).get('root', 'downloads')
            root_path = os.path.join(SCRIPT_DIR, root)
            os.makedirs(root_path, exist_ok=True)
            for folder_path in config.get('structure', {}).get('folders', []):
                if folder_path:
                    parts = folder_path.split('/')
                    os.makedirs(os.path.join(root_path, *parts), exist_ok=True)

            self.send_json({'ok': True})
        except Exception as e:
            self.send_json({'error': str(e)}, 500)

    # ---------- /api/start ----------

    def _start(self):
        try:
            if not os.path.exists(CONFIG_FILE):
                self.send_json({'error': 'config.json が見つかりません'}, 400)
                return
            if not os.path.exists(LIST_FILE):
                self.send_json({'error': 'list.txt が見つかりません'}, 400)
                return

            with open(CONFIG_FILE, encoding='utf-8') as f:
                config = json.load(f)

            with open(LIST_FILE, encoding='utf-8') as f:
                lines = [l.strip() for l in f if l.strip()]

            videos = []
            for line in lines:
                parts = line.split('\t', 1)
                videos.append({
                    'url':   parts[0],
                    'title': parts[1] if len(parts) > 1 else parts[0],
                })

            # 進捗リセット
            with download_lock:
                download_progress.clear()
                for v in videos:
                    download_progress[v['url']] = {
                        'title':   v['title'],
                        'status':  'pending',
                        'percent': 0,
                        'speed':   '',
                        'eta':     '',
                    }

            broadcast({'type': 'start', 'total': len(videos)})

            thread = threading.Thread(
                target=run_downloads, args=(config, videos), daemon=True
            )
            thread.start()

            self.send_json({'ok': True, 'total': len(videos)})

        except Exception as e:
            self.send_json({'error': str(e)}, 500)

    # ---------- /api/shutdown ----------

    def _shutdown(self):
        try:
            # キャッシュファイルを削除
            for f in [CONFIG_FILE, LIST_FILE]:
                try:
                    if os.path.exists(f):
                        os.remove(f)
                except Exception:
                    pass
            self.send_json({'ok': True})
            # レスポンス送信後にサーバーを停止
            threading.Thread(
                target=lambda: (time.sleep(0.3), _httpd.shutdown()),
                daemon=True
            ).start()
        except Exception as e:
            self.send_json({'error': str(e)}, 500)


# ============================================================
# カスタムサーバー（ConnectionResetError を抑制）
# ============================================================
class QuietServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        exc_type = sys.exc_info()[0]
        if exc_type in (ConnectionResetError, BrokenPipeError):
            return
        super().handle_error(request, client_address)


# ============================================================
# エントリーポイント
# ============================================================
def _banner(port: int):
    """起動バナーを表示する"""
    # Windows コンソールの ANSI 有効化
    if sys.platform == 'win32':
        os.system('')

    W = 40  # ボックス内幅（視覚的文字数）
    top = f'  {_DIM}╭{"─" * W}╮{_R}'
    bot = f'  {_DIM}╰{"─" * W}╯{_R}'

    # ANSIエスケープを除いた視覚的長さ
    _ansi = re.compile(r'\033\[[0-9;]*m')
    def vlen(s): return len(_ansi.sub('', s))

    def row(text=''):
        pad = W - vlen(text) - 2
        return f'  {_DIM}│{_R}  {text}{" " * pad}{_DIM}│{_R}'

    print()
    print(top)
    print(row())
    print(row(f'{_B}YT Downloader Pro{_R}'))
    print(row(f'{_CYAN}http://localhost:{port}{_R}'))
    print(row())
    print(bot)
    print(f'  {_DIM}停止: Ctrl+C  またはブラウザの「終了」ボタン{_R}')
    print()
    sys.stdout.flush()


def main():
    global _httpd

    try:
        os.makedirs(DOWNLOADS_DIR, exist_ok=True)
    except Exception as e:
        print(f'{_RED}[エラー]{_R} downloadsフォルダの作成に失敗: {e}')
        sys.exit(1)

    try:
        _httpd = QuietServer(('localhost', 8080), Handler)
    except OSError as e:
        print(f'{_RED}[エラー]{_R} ポート8080 を使用できません: {e}')
        print('  別のアプリがポート8080を使用しています。')
        input('Enter で終了...')
        sys.exit(1)

    _banner(8080)

    try:
        _httpd.serve_forever()
    except KeyboardInterrupt:
        pass

    print(f'\n  {_DIM}サーバーが終了しました。{_R}')


if __name__ == '__main__':
    main()
