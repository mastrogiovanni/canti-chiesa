#!/bin/sh
# Apre la pagina di proiezione a tutto schermo sull'uscita HDMI.
# Avviato dalla sessione grafica (autostart di labwc), non da systemd.
DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT=$(grep -E '^CANTI_PORT=' "$DIR/.env" 2>/dev/null | cut -d= -f2); PORT=${PORT:-8787}
CERT=$(grep -E '^TLS_CERT=' "$DIR/.env" 2>/dev/null | cut -d= -f2)
SCHEME=http; [ -n "$CERT" ] && SCHEME=https
URL="$SCHEME://127.0.0.1:$PORT/projector"

# Attende che il server risponda (max ~60 s).
i=0
until curl -ksf "$SCHEME://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 || [ $i -ge 60 ]; do
  sleep 1; i=$((i + 1))
done

BROWSER=$(command -v chromium || command -v chromium-browser)
# Evita il messaggio "Chromium non si è chiuso correttamente" dopo uno spegnimento brusco.
PREFS="$HOME/.config/chromium/Default/Preferences"
[ -f "$PREFS" ] && sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"[^"]*"/"exit_type":"Normal"/' "$PREFS"

# Se Chromium si chiude (crash, Alt+F4), viene riaperto.
while true; do
  "$BROWSER" --kiosk --noerrdialogs --disable-infobars --no-first-run \
    --disable-session-crashed-bubble --disable-features=Translate,TranslateUI \
    --password-store=basic --check-for-update-interval=31536000 \
    --start-fullscreen "$URL"
  sleep 2
done
