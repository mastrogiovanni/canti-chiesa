#!/bin/sh
# Ferma o riavvia la proiezione a tutto schermo (Chromium in kiosk).
#   kiosk stop     chiude Chromium e torna al desktop del Raspberry
#   kiosk start    riapre la proiezione a tutto schermo
#   kiosk status   dice se il kiosk è attivo
# Funziona sia da un terminale sul Pi sia via SSH. Il server (canti.service)
# resta acceso: si ferma solo il browser.
DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"

# Modelli ancorati all'inizio della riga di comando, per non colpire altri processi.
LOOP="^/bin/sh $DIR/deploy/kiosk.sh"
BROWSER="^/usr/lib/chromium/chromium .*--kiosk"

running() { pgrep -f "$LOOP" >/dev/null; }

case "$1" in
  stop)
    # Prima il ciclo che riapre Chromium, poi Chromium stesso.
    pkill -f "$LOOP"
    pkill -f "$BROWSER"
    echo "Kiosk fermato: il Raspberry mostra il desktop."
    ;;
  start)
    if running; then echo "Kiosk già attivo."; exit 0; fi
    # Da SSH mancano le variabili della sessione grafica: le prende dal
    # compositor (labwc) in esecuzione, altrimenti Chromium cerca X11 e si chiude.
    WM=$(pgrep -u "$(id -u)" -x labwc | head -1)
    if [ -n "$WM" ]; then
      for v in $(tr '\0' '\n' < "/proc/$WM/environ" | grep -E '^(XDG_SESSION_TYPE|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|XDG_CURRENT_DESKTOP)='); do
        export "$v"
      done
    fi
    export XDG_SESSION_TYPE="${XDG_SESSION_TYPE:-wayland}"
    export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    if [ -z "$WAYLAND_DISPLAY" ]; then
      WAYLAND_DISPLAY=$(ls "$XDG_RUNTIME_DIR" 2>/dev/null | grep -E '^wayland-[0-9]+$' | head -1)
      export WAYLAND_DISPLAY
    fi
    [ -n "$WAYLAND_DISPLAY" ] || { echo "Nessuna sessione grafica attiva."; exit 1; }
    setsid "$DIR/deploy/kiosk.sh" >/dev/null 2>&1 < /dev/null &
    echo "Kiosk avviato."
    ;;
  status)
    if running; then echo "Kiosk attivo."; else echo "Kiosk fermo."; fi
    ;;
  *)
    echo "Uso: kiosk stop | start | status"; exit 1
    ;;
esac
