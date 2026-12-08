#!/bin/sh
# Installazione su Raspberry Pi OS (Desktop). Eseguire come utente normale
# dalla cartella del progetto:  sh deploy/install.sh
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
USER_NAME="$(id -un)"
cd "$DIR"

echo "==> Cartella: $DIR  utente: $USER_NAME"
mkdir -p canti data
chmod +x deploy/kiosk.sh deploy/kiosk-ctl.sh deploy/display-cec.sh

if [ ! -f .env ]; then
  cp .env.example .env
  printf "Codice di accesso per l'app (es. 4-6 cifre): "
  read -r CODE
  sed -i "s/^ACCESS_CODE=.*/ACCESS_CODE=$CODE/" .env
  printf "Nome della parrocchia (per lo schermo logo): "
  read -r PARISH
  sed -i "s|^PARISH_NAME=.*|PARISH_NAME=$PARISH|" .env
  chmod 600 .env
fi

if ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
  echo "==> Installazione di Chromium"
  sudo apt-get update
  sudo apt-get install -y chromium
fi

echo "==> Comando kiosk (stop|start|status) per tornare al desktop del Pi"
sudo ln -sf "$DIR/deploy/kiosk-ctl.sh" /usr/local/bin/kiosk

echo "==> Servizio systemd"
sed -e "s|__USER__|$USER_NAME|g" -e "s|__DIR__|$DIR|g" deploy/canti.service | sudo tee /etc/systemd/system/canti.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable canti.service
sudo systemctl restart canti.service

echo "==> Avvio automatico del browser a tutto schermo (labwc)"
mkdir -p "$HOME/.config/labwc"
AUTOSTART="$HOME/.config/labwc/autostart"
touch "$AUTOSTART"
grep -q "deploy/kiosk.sh" "$AUTOSTART" || echo "$DIR/deploy/kiosk.sh &" >> "$AUTOSTART"

echo "==> Accesso automatico al desktop e niente salvaschermo"
sudo raspi-config nonint do_boot_behaviour B4 || true
sudo raspi-config nonint do_blanking 1 || true

IP=$(hostname -I | awk '{print $1}')
PORT=$(grep -E '^CANTI_PORT=' .env | cut -d= -f2); PORT=${PORT:-80}
CERT=$(grep -E '^TLS_CERT=' .env | cut -d= -f2)
SCHEME=http; [ -n "$CERT" ] && SCHEME=https
SUFFIX=":$PORT"
{ [ "$SCHEME:$PORT" = "http:80" ] || [ "$SCHEME:$PORT" = "https:443" ]; } && SUFFIX=""
echo
echo "Fatto. Riavviare con: sudo reboot"
echo "Poi dal telefono aprire: $SCHEME://$IP$SUFFIX/  (oppure $SCHEME://$(hostname).local$SUFFIX/)"
