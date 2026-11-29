#!/bin/sh
# Esempio di hook per accendere/spegnere il proiettore via HDMI-CEC.
# Uso nel file .env:
#   DISPLAY_ON_COMMAND=/home/pi/canti-in-chiesa/deploy/display-cec.sh on
#   DISPLAY_OFF_COMMAND=/home/pi/canti-in-chiesa/deploy/display-cec.sh off
# Richiede: sudo apt install v4l-utils  (fornisce cec-ctl)
# Va provato sul proiettore reale: non tutti supportano CEC.
set -e
DEV=/dev/cec0
cec-ctl -d "$DEV" --playback >/dev/null
case "$1" in
  on)  cec-ctl -d "$DEV" --to 0 --image-view-on ;;
  off) cec-ctl -d "$DEV" --to 0 --standby ;;
  *)   echo "uso: $0 on|off" >&2; exit 2 ;;
esac
