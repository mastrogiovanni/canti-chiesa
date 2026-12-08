#!/usr/bin/env python3
"""Canti in Chiesa: server di proiezione e regia per Raspberry Pi.

Nessuna dipendenza esterna. Serve:
  * la PWA di regia (cartella ``web/``), protetta da un codice di accesso;
  * la pagina di proiezione (``/projector``) aperta a tutto schermo sull'HDMI;
  * un'API JSON per canti, celebrazioni e comandi del proiettore.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import mimetypes
import os
import re
import shlex
import ssl
import subprocess
import threading
import time
import unicodedata
import uuid
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent


def load_env(path: Path) -> None:
    """Carica un file .env semplice (CHIAVE=valore) senza sovrascrivere l'ambiente."""
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key, value)


load_env(ROOT / ".env")


def env_path(name: str, default: str) -> Path:
    p = Path(os.getenv(name, default)).expanduser()
    return p if p.is_absolute() else ROOT / p


HOST = os.getenv("CANTI_HOST", "0.0.0.0")
PORT = int(os.getenv("CANTI_PORT", "8787"))
ACCESS_CODE = os.getenv("ACCESS_CODE", "").strip()
SONGS_DIR = env_path("SONGS_DIR", "canti")
DATA_DIR = env_path("DATA_DIR", "data")
WEB_DIR = ROOT / "web"
PARISH_NAME = os.getenv("PARISH_NAME", "Canti in Chiesa").strip()
TLS_CERT = os.getenv("TLS_CERT", "").strip()
TLS_KEY = os.getenv("TLS_KEY", "").strip()
MAX_BODY = 256_000
LONG_POLL_SECONDS = 25
COOKIE = "canti_auth"

if not ACCESS_CODE:
    raise SystemExit("ACCESS_CODE non impostato: aggiungerlo al file .env")

# Il token del cookie deriva dal codice: cambiando il codice tutti i dispositivi
# devono rifare l'accesso.
AUTH_TOKEN = hashlib.sha256(f"canti-in-chiesa:{ACCESS_CODE}".encode()).hexdigest()


# --------------------------------------------------------------------------- canti

def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "canto"


def parse_song(path: Path) -> dict:
    """Legge un canto in formato testo.

    * Le strofe sono separate da una o più righe vuote.
    * Righe iniziali facoltative ``# chiave: valore`` (titolo, autore, tag).
    * Una riga ``[Rit.]`` all'inizio di una strofa ne diventa l'etichetta.
    """
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("latin-1")
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")

    meta: dict[str, str] = {}
    while lines and (lines[0].startswith("#") or (not lines[0].strip() and not meta)):
        line = lines.pop(0)
        if line.startswith("#") and ":" in line:
            key, value = line[1:].split(":", 1)
            meta[key.strip().lower()] = value.strip()

    stanzas: list[dict] = []
    for block in re.split(r"\n[ \t]*\n", "\n".join(lines).strip()):
        rows = [" ".join(r.split()) for r in block.split("\n") if r.strip()]
        if not rows:
            continue
        label = ""
        m = re.fullmatch(r"\[(.{1,30})\]", rows[0])
        if m and len(rows) > 1:
            label = m.group(1)
            rows = rows[1:]
        stanzas.append({"label": label, "lines": rows})

    tags = [t.strip().lower() for t in re.split(r"[,;]", meta.get("tag", meta.get("tags", ""))) if t.strip()]
    return {
        "title": meta.get("titolo") or meta.get("title") or path.stem,
        "author": meta.get("autore") or meta.get("author") or "",
        "tags": tags,
        "stanzas": stanzas,
    }


class SongLibrary:
    """Indice dei canti della cartella, ricaricato quando i file cambiano."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.lock = threading.Lock()
        self.signature: tuple = ()
        self.songs: dict[str, dict] = {}

    def _scan(self) -> None:
        files = sorted(p for p in self.folder.glob("*.txt") if p.is_file()) if self.folder.is_dir() else []
        signature = tuple((p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in files)
        if signature == self.signature:
            return
        songs: dict[str, dict] = {}
        for p in files:
            try:
                song = parse_song(p)
            except OSError as exc:
                print(f"Impossibile leggere {p.name}: {exc}")
                continue
            sid, n = slugify(p.stem), 2
            base = sid
            while sid in songs:
                sid, n = f"{base}-{n}", n + 1
            song["id"] = sid
            songs[sid] = song
        self.songs = dict(sorted(songs.items(), key=lambda kv: kv[1]["title"].casefold()))
        self.signature = signature

    def all(self) -> dict[str, dict]:
        with self.lock:
            self._scan()
            return self.songs

    def get(self, sid: str) -> dict | None:
        return self.all().get(sid)


library = SongLibrary(SONGS_DIR)


# ------------------------------------------------------------------ celebrazioni

class Celebrations:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.lock = threading.Lock()

    def _read(self) -> list[dict]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except FileNotFoundError:
            return []

    def _write(self, items: list[dict]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)

    def list(self) -> list[dict]:
        with self.lock:
            return sorted(self._read(), key=lambda c: (c.get("date") or "", c.get("name", "")), reverse=True)

    def get(self, cid: str) -> dict | None:
        with self.lock:
            return next((c for c in self._read() if c["id"] == cid), None)

    @staticmethod
    def clean(data: dict, current: dict | None = None) -> dict:
        item = dict(current or {})
        if "name" in data or current is None:
            name = str(data.get("name", "")).strip()[:120]
            if not name:
                raise ValueError("Il nome della celebrazione è obbligatorio")
            item["name"] = name
        if "date" in data:
            date = str(data.get("date") or "")
            if date and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
                raise ValueError("Data non valida (AAAA-MM-GG)")
            item["date"] = date
        if "songs" in data or current is None:
            songs = data.get("songs", [])
            if not isinstance(songs, list) or not all(isinstance(s, str) for s in songs):
                raise ValueError("songs deve essere un elenco di identificativi")
            item["songs"] = [s[:200] for s in songs][:200]
        return item

    def create(self, data: dict) -> dict:
        item = self.clean(data)
        item.setdefault("date", "")
        item["id"] = uuid.uuid4().hex[:12]
        with self.lock:
            items = self._read()
            items.append(item)
            self._write(items)
        return item

    def update(self, cid: str, data: dict) -> dict:
        with self.lock:
            items = self._read()
            for i, c in enumerate(items):
                if c["id"] == cid:
                    items[i] = self.clean(data, c)
                    self._write(items)
                    return items[i]
        raise KeyError(cid)

    def delete(self, cid: str) -> None:
        with self.lock:
            items = self._read()
            remaining = [c for c in items if c["id"] != cid]
            if len(remaining) == len(items):
                raise KeyError(cid)
            self._write(remaining)


celebrations = Celebrations(DATA_DIR / "celebrazioni.json")


# ------------------------------------------------------------------ stato proiettore

def run_hook(name: str) -> bool:
    """Esegue un comando configurato dall'amministratore nel file .env."""
    configured = os.getenv(name, "").strip()
    if configured:
        subprocess.run(shlex.split(configured), check=True, timeout=10)
        return True
    return False


class Projector:
    SCREENS = ("lyrics", "black", "logo")

    def __init__(self) -> None:
        self.cond = threading.Condition()
        self.version = 1
        self.screen = "logo"
        self.song: dict | None = None
        self.stanza = 0
        self.celebration: str | None = None
        self.position = -1
        # Diverso a ogni avvio: dopo un riavvio la pagina di proiezione si ricarica
        # da sola e prende eventuali file aggiornati.
        self.reload = int(time.time())
        self.settings = {"scale": 1.0, "showTitle": True, "showCounter": True, "uppercase": False}

    def snapshot(self) -> dict:
        song = self.song
        current = None
        if song and 0 <= self.stanza < len(song["stanzas"]):
            current = song["stanzas"][self.stanza]
        return {
            "version": self.version,
            "screen": self.screen,
            "song": {"id": song["id"], "title": song["title"], "stanzas": song["stanzas"]} if song else None,
            "stanza": self.stanza,
            "current": current,
            "celebration": self.celebration,
            "position": self.position,
            "settings": dict(self.settings),
            "reload": self.reload,
            "parish": PARISH_NAME,
            "hooks": {"display": bool(os.getenv("DISPLAY_ON_COMMAND") or os.getenv("DISPLAY_OFF_COMMAND"))},
        }

    def wait(self, since: int, timeout: float) -> dict:
        with self.cond:
            self.cond.wait_for(lambda: self.version != since, timeout=timeout)
            return self.snapshot()

    def _changed(self) -> None:
        self.version += 1
        self.cond.notify_all()

    def _load_song(self, sid: str) -> dict:
        song = library.get(sid)
        if not song:
            raise ValueError("Canto non trovato")
        if not song["stanzas"]:
            raise ValueError("Il canto non contiene strofe")
        return song

    def control(self, data: dict) -> dict:
        action = data.get("action")
        with self.cond:
            if action == "project":
                song = self._load_song(str(data.get("song", "")))
                self.song = song
                self.stanza = max(0, min(int(data.get("stanza", 0)), len(song["stanzas"]) - 1))
                self.screen = "lyrics"
                if "celebration" in data:
                    self.celebration = data.get("celebration") or None
                    self.position = int(data.get("position", -1)) if self.celebration else -1
            elif action == "stanza":
                if not self.song:
                    raise ValueError("Nessun canto attivo")
                self.stanza = max(0, min(int(data.get("index", 0)), len(self.song["stanzas"]) - 1))
                self.screen = "lyrics"
            elif action in ("next", "prev"):
                if not self.song:
                    raise ValueError("Nessun canto attivo")
                step = 1 if action == "next" else -1
                self.stanza = max(0, min(self.stanza + step, len(self.song["stanzas"]) - 1))
                self.screen = "lyrics"
            elif action in ("nextSong", "prevSong"):
                cel = celebrations.get(self.celebration or "")
                if not cel or not cel["songs"]:
                    raise ValueError("Nessuna celebrazione attiva")
                step = 1 if action == "nextSong" else -1
                pos = max(0, min(self.position + step, len(cel["songs"]) - 1))
                song = self._load_song(cel["songs"][pos])
                # Lo schermo resta com'è: se il testo era in onda compare la prima strofa.
                self.song, self.stanza, self.position = song, 0, pos
            elif action == "celebration":
                cid = data.get("id") or None
                if cid and not celebrations.get(cid):
                    raise ValueError("Celebrazione non trovata")
                self.celebration = cid
                self.position = -1
            elif action == "screen":
                screen = data.get("value")
                if screen not in self.SCREENS:
                    raise ValueError("Schermata non valida")
                if screen == "lyrics" and not self.song:
                    raise ValueError("Nessun canto attivo")
                self.screen = screen
            elif action == "settings":
                s = data.get("settings", {})
                if "scale" in s:
                    self.settings["scale"] = round(max(0.5, min(float(s["scale"]), 1.6)), 2)
                for key in ("showTitle", "showCounter", "uppercase"):
                    if key in s:
                        self.settings[key] = bool(s[key])
            elif action == "stop":
                self.song, self.stanza, self.screen = None, 0, "logo"
            elif action == "reload":
                self.reload += 1
            elif action == "display":
                # Gli hook sono eseguiti fuori dal lock (possono durare secondi).
                pass
            else:
                raise ValueError("Comando sconosciuto")
            self._changed()
            snap = self.snapshot()
        if action == "display":
            if not run_hook("DISPLAY_ON_COMMAND" if data.get("on") else "DISPLAY_OFF_COMMAND"):
                raise ValueError("Comando display non configurato nel file .env")
        return snap


projector = Projector()


# ------------------------------------------------------------------ aggiornamenti da git

class Updater:
    """Scarica gli aggiornamenti dal repository git (canti nuovi, correzioni all'app).

    Solo fast-forward: le modifiche fatte a mano sul Pi non vengono mai sovrascritte.
    Se cambia il codice Python il server si chiude e systemd (Restart=always) lo riavvia.
    """

    GIT_ENV = {
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_SSH_COMMAND": "ssh -o BatchMode=yes -o ConnectTimeout=15",
        "LC_ALL": "C",
    }

    def __init__(self, repo: Path) -> None:
        self.repo = repo
        self.lock = threading.Lock()

    def _git(self, *args: str, timeout: float = 20) -> str:
        try:
            res = subprocess.run(
                ["git", *args], cwd=self.repo, capture_output=True, text=True,
                timeout=timeout, env={**os.environ, **self.GIT_ENV},
            )
        except FileNotFoundError:
            raise ValueError("git non è installato sul Raspberry") from None
        except subprocess.TimeoutExpired:
            raise ValueError("git non risponde: controllare la connessione a internet") from None
        if res.returncode != 0:
            msg = (res.stderr or res.stdout).strip().splitlines()
            raise ValueError("git: " + (msg[-1] if msg else f"errore {res.returncode}"))
        return res.stdout.strip()

    def version(self) -> dict:
        if not (self.repo / ".git").exists():
            return {"git": False}
        try:
            commit, date, subject = self._git("log", "-1", "--format=%h%x00%cs%x00%s").split("\0")
        except ValueError:
            return {"git": False}
        return {"git": True, "commit": commit, "date": date, "subject": subject}

    def _pending(self) -> list[dict]:
        out = self._git("log", "--format=%h%x00%cs%x00%s", "HEAD..@{u}")
        return [dict(zip(("commit", "date", "subject"), line.split("\0"))) for line in out.splitlines()]

    def check(self) -> dict:
        with self.lock:
            self._git("rev-parse", "--abbrev-ref", "@{u}")  # errore chiaro se manca il ramo remoto
            try:
                self._git("fetch", "--quiet", timeout=60)
            except ValueError as exc:
                raise ValueError(f"Impossibile contattare il repository ({exc})") from None
            return {**self.version(), "pending": self._pending()}

    def apply(self) -> dict:
        with self.lock:
            self._git("fetch", "--quiet", timeout=60)
            pending = self._pending()
            if not pending:
                return {**self.version(), "updated": False, "restart": False}
            old = self._git("rev-parse", "HEAD")
            self._git("merge", "--ff-only", "--quiet", "@{u}", timeout=60)
            changed = self._git("diff", "--name-only", old, "HEAD").splitlines()
        # Canti e file web sono letti dal disco a ogni richiesta: basta ricaricarli.
        restart = any(p.endswith(".py") for p in changed)
        songs = sum(1 for p in changed if p.endswith(".txt") and (self.repo / p).resolve().parent == SONGS_DIR)
        with projector.cond:
            projector.reload += 1  # la pagina di proiezione si ricarica con i file nuovi
            projector._changed()
        if restart:
            print("Aggiornamento con codice nuovo: riavvio del server", flush=True)
            threading.Timer(1.0, os._exit, (0,)).start()
        return {
            **self.version(), "updated": True, "restart": restart, "applied": pending, "songs": songs,
            "deploy": any(p.startswith("deploy/") for p in changed),
        }


updater = Updater(ROOT)


# ------------------------------------------------------------------ HTTP

failed_logins: dict[str, list[float]] = {}
failed_lock = threading.Lock()


def is_loopback(addr: str) -> bool:
    try:
        return ipaddress.ip_address(addr).is_loopback
    except ValueError:
        return False


class Handler(BaseHTTPRequestHandler):
    server_version = "CantiInChiesa/2.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: object) -> None:
        if os.getenv("CANTI_LOG", "1") != "0":
            print(f"{self.address_string()} - {fmt % args}", flush=True)

    # -- helpers
    def _send(self, status: int, body: bytes, ctype: str, headers: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, payload: object, headers: dict | None = None) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode()
        self._send(status, body, "application/json; charset=utf-8", {"Cache-Control": "no-store", **(headers or {})})

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length > MAX_BODY:
            raise ValueError("Richiesta troppo grande")
        data = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(data, dict):
            raise ValueError("Il corpo deve essere un oggetto JSON")
        return data

    def _authorized(self) -> bool:
        # Il browser kiosk del Raspberry (stessa macchina) non deve fare login.
        if is_loopback(self.client_address[0]) and os.getenv("LOCAL_NO_AUTH", "1") == "1":
            return True
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        token = cookie[COOKIE].value if COOKIE in cookie else ""
        header = self.headers.get("Authorization", "").removeprefix("Bearer ").strip()
        return any(hmac.compare_digest(t, AUTH_TOKEN) for t in (token, header) if t)

    def _static(self, rel: str) -> None:
        target = (WEB_DIR / rel).resolve()
        if WEB_DIR not in target.parents or not target.is_file():
            self._json(404, {"error": "Risorsa non trovata"})
            return
        ctype = {
            ".webmanifest": "application/manifest+json",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".html": "text/html; charset=utf-8",
            ".svg": "image/svg+xml",
            ".woff2": "font/woff2",
        }.get(target.suffix) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        headers = {"Cache-Control": "no-cache"}
        if target.name == "sw.js":
            headers["Service-Worker-Allowed"] = "/"
        self._send(200, target.read_bytes(), ctype, headers)

    # -- routing
    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        url = urlparse(self.path)
        path = url.path
        if path in ("/", "/index.html"):
            return self._static("index.html")
        if path == "/favicon.ico":
            return self._static("icons/icon-192.png")
        if path in ("/projector", "/projector.html"):
            return self._static("projector.html")
        if not path.startswith("/api/"):
            return self._static(unquote(path.lstrip("/")))
        if path == "/api/health":
            return self._json(200, {"ok": True})
        if not self._authorized():
            return self._json(401, {"error": "Codice di accesso richiesto"})
        qs = parse_qs(url.query)
        if path == "/api/me":
            return self._json(200, {"ok": True, "parish": PARISH_NAME})
        if path == "/api/version":
            return self._json(200, updater.version())
        if path == "/api/songs":
            songs = [
                {"id": s["id"], "title": s["title"], "author": s["author"], "tags": s["tags"],
                 "first": s["stanzas"][0]["lines"][0] if s["stanzas"] else "", "count": len(s["stanzas"]),
                 "text": " ".join(" ".join(st["lines"]) for st in s["stanzas"])}
                for s in library.all().values()
            ]
            return self._json(200, songs)
        if path.startswith("/api/songs/"):
            song = library.get(unquote(path.removeprefix("/api/songs/")))
            return self._json(200, song) if song else self._json(404, {"error": "Canto non trovato"})
        if path == "/api/celebrations":
            return self._json(200, celebrations.list())
        if path.startswith("/api/celebrations/"):
            cel = celebrations.get(path.rsplit("/", 1)[1])
            return self._json(200, cel) if cel else self._json(404, {"error": "Celebrazione non trovata"})
        if path == "/api/state":
            since = int(qs.get("since", ["0"])[0] or 0)
            if since:
                return self._json(200, projector.wait(since, LONG_POLL_SECONDS))
            with projector.cond:
                return self._json(200, projector.snapshot())
        self._json(404, {"error": "Risorsa non trovata"})

    def do_POST(self) -> None:
        self._mutate("POST")

    def do_PUT(self) -> None:
        self._mutate("PUT")

    def do_DELETE(self) -> None:
        self._mutate("DELETE")

    def _login(self, data: dict) -> None:
        ip = self.client_address[0]
        now = time.time()
        with failed_lock:
            recent = [t for t in failed_logins.get(ip, []) if now - t < 300]
            failed_logins[ip] = recent
            if len(recent) >= 10:
                return self._json(429, {"error": "Troppi tentativi: riprovare tra qualche minuto"})
        code = str(data.get("code", "")).strip()
        if not hmac.compare_digest(code.encode(), ACCESS_CODE.encode()):
            with failed_lock:
                failed_logins.setdefault(ip, []).append(now)
            time.sleep(0.7)
            return self._json(401, {"error": "Codice non valido"})
        secure = "; Secure" if TLS_CERT else ""
        cookie = f"{COOKIE}={AUTH_TOKEN}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict{secure}"
        self._json(200, {"ok": True, "parish": PARISH_NAME}, {"Set-Cookie": cookie})

    def _mutate(self, method: str) -> None:
        path = urlparse(self.path).path
        try:
            data = self._body() if method != "DELETE" else {}
            if path == "/api/login" and method == "POST":
                return self._login(data)
            if path == "/api/logout" and method == "POST":
                return self._json(200, {"ok": True}, {"Set-Cookie": f"{COOKIE}=; Path=/; Max-Age=0"})
            if not self._authorized():
                return self._json(401, {"error": "Codice di accesso richiesto"})
            if path == "/api/control" and method == "POST":
                return self._json(200, projector.control(data))
            if path == "/api/update/check" and method == "POST":
                return self._json(200, updater.check())
            if path == "/api/update/apply" and method == "POST":
                return self._json(200, updater.apply())
            if path == "/api/celebrations" and method == "POST":
                return self._json(201, celebrations.create(data))
            if path.startswith("/api/celebrations/"):
                cid = path.rsplit("/", 1)[1]
                if method == "PUT":
                    return self._json(200, celebrations.update(cid, data))
                if method == "DELETE":
                    celebrations.delete(cid)
                    with projector.cond:
                        if projector.celebration == cid:
                            projector.celebration, projector.position = None, -1
                            projector._changed()
                    return self._json(200, {"ok": True})
            self._json(404, {"error": "Risorsa non trovata"})
        except KeyError:
            self._json(404, {"error": "Celebrazione non trovata"})
        except (ValueError, TypeError, json.JSONDecodeError) as exc:
            self._json(400, {"error": str(exc)})
        except (subprocess.SubprocessError, OSError) as exc:
            self._json(500, {"error": f"Comando fallito: {exc}"})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main() -> None:
    SONGS_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    server = Server((HOST, PORT), Handler)
    scheme = "http"
    if TLS_CERT and TLS_KEY:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(env_path("TLS_CERT", TLS_CERT), env_path("TLS_KEY", TLS_KEY))
        # Handshake nel thread della richiesta, così un client lento non blocca gli altri.
        server.socket = ctx.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
        scheme = "https"
    print(f"Canti in Chiesa: {len(library.all())} canti da {SONGS_DIR}")
    print(f"Regia:      {scheme}://{HOST}:{PORT}/")
    print(f"Proiezione: {scheme}://127.0.0.1:{PORT}/projector")
    server.serve_forever()


if __name__ == "__main__":
    main()
