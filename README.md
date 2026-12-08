# Canti in Chiesa — regia e proiezione su Raspberry Pi

Un Raspberry Pi collegato al proiettore via HDMI mostra a tutto schermo il testo dei canti. Dal telefono o dal tablet, con un'app installabile (PWA) protetta da un codice di accesso, si sceglie il canto e si passa da una strofa all'altra. Prima della celebrazione si prepara la **scaletta**: durante la Messa si passa al canto successivo con un tocco, senza cercarlo.

- Server Python senza dipendenze esterne (`server.py`), che serve sia l'app sia la pagina di proiezione.
- Canti: un file `.txt` per canto nella cartella `canti/`. Le modifiche ai file sono lette subito, senza riavviare.
- Celebrazioni salvate in `data/celebrazioni.json`, condivise fra tutti i dispositivi collegati.
- Più telefoni possono pilotare insieme: tutti vedono in tempo reale cosa è proiettato.

```
 Telefono / tablet (PWA)  ──Wi-Fi──►  Raspberry Pi  ──HDMI──►  Proiettore
   sceglie canto e strofa           server.py + Chromium kiosk
```

## Formato dei canti

Un file di testo UTF-8 per canto in `canti/`. Il nome del file è il titolo; le strofe sono separate da una riga vuota. Ogni strofa diventa una schermata e ogni riga del file resta una riga intera sullo schermo.

```text
# tag: ingresso, natale
# autore: J. F. Wade

Adeste fideles, laeti triumphantes,
venite, venite in Bethlehem.
Natum videte Regem angelorum.

[Rit.]
Venite adoremus, venite adoremus,
venite adoremus Dominum.

En grege relicto, humiles ad cunas
vocati pastores approperant.
```

Le righe iniziali `# chiave: valore` sono facoltative: `titolo` (se diverso dal nome del file), `autore` e `tag` (servono da filtri nell'elenco). Una riga `[Rit.]` (o `[Finale]`, `[Coro]`…) in testa a una strofa ne diventa l'etichetta. Se il ritornello va ripetuto, va riscritto nel file ogni volta che si canta: lo scorrimento segue l'ordine del file.

In `canti/` c'è il repertorio della parrocchia (circa 170 canti). Il progetto è a uso interno e il repository è privato: alcuni testi sono protetti da diritto d'autore e non vanno pubblicati.

## L'app di regia

| Sezione | Cosa fa |
|---|---|
| **Canti** | Ricerca per titolo o per testo e filtro per tag. Toccando una strofa la si proietta. Con **+** si aggiunge il canto a una celebrazione. |
| **Celebrazioni** | Crea una scaletta (nome e data), aggiungi i canti, riordinali con ↑ ↓. **Avvia** proietta il primo canto e apre la Regia. |
| **Regia** | Anteprima di ciò che è in onda (tocca o scorri per avanzare), strofa ◀ ▶, canto precedente/successivo della scaletta, schermo *Testo / Nero / Logo*, dimensione del testo, titolo e numero di strofa sì/no, tutto maiuscolo, ricarica della pagina sul proiettore, accensione e spegnimento del proiettore (se configurati), aggiornamento di canti e app da GitHub. |

Quando un canto è in onda compare una barra in basso con ◀ ▶, visibile in ogni sezione. All'ultima strofa il pulsante principale della Regia diventa **Canto succ.**

Scorciatoie da tastiera (utili anche con un telecomando per presentazioni USB/Bluetooth, che invia PagSu/PagGiù): `←` `→` `PagSu` `PagGiù` strofa, `N`/`P` canto, `B` o `.` nero, `L` logo, `T` testo.

## Sviluppo in locale

```sh
cp .env.example .env        # impostare ACCESS_CODE e CANTI_PORT=8787
python3 server.py           # oppure: uv run server.py
```

Sul Pi il server ascolta sulla porta 80; sul proprio computer conviene una porta alta come 8787, che non richiede permessi di root.

- Regia: <http://localhost:8787/>
- Proiezione: <http://localhost:8787/projector> (`F` per lo schermo intero)

Le richieste da `127.0.0.1` non chiedono il codice: così il browser del Pi apre la proiezione senza fare login. Per provare la schermata del codice, aprire l'app dall'IP di rete del computer.

---

## Installazione su Raspberry Pi

### 1. Hardware e sistema

- Raspberry Pi 4 o 5 (bastano 2 GB), alimentatore ufficiale, microSD da 16 GB o più.
- Cavo HDMI verso il proiettore: sul Pi 4/5 usare la porta **HDMI0**, quella vicina all'alimentazione.
- Con **Raspberry Pi Imager** installare *Raspberry Pi OS (64-bit)* con desktop (non la versione Lite: serve la sessione grafica per il browser). Nelle impostazioni avanzate di Imager:
  - nome host, ad esempio `canti` (il Pi sarà raggiungibile come `canti.local`);
  - utente e password;
  - la rete Wi-Fi della parrocchia (se c'è; altrimenti vedi il punto 6);
  - **SSH abilitato**.

Avviare il Pi con il proiettore già collegato e acceso, poi collegarsi da un computer:

```sh
ssh utente@canti.local
sudo apt update && sudo apt full-upgrade -y
```

Raspberry Pi OS include già Python 3; se Chromium non è presente, lo installa lo script del punto 3. Le versioni recenti (Bookworm aggiornato e Trixie) usano il compositor **labwc**, sul quale si basa l'installazione automatica qui sotto.

### 2. Copiare il progetto

Dal computer, nella cartella del progetto:

```sh
rsync -av --exclude .git --exclude .venv --exclude data --exclude .env ./ utente@canti.local:~/canti-in-chiesa/
```

In alternativa, ed è il modo consigliato, clonare il repository sul Pi: così i canti nuovi e le correzioni si installano dall'app (punto 9, *Aggiornamenti*).

```sh
git clone git@github.com:mastrogiovanni/canti-chiesa.git ~/canti-in-chiesa
```

Se il repository è privato, creare sul Pi una chiave (`ssh-keygen -t ed25519`) e aggiungerla come *Deploy key* in sola lettura nelle impostazioni del repository su GitHub.

Senza git, i canti si aggiornano ricopiando i `.txt`:

```sh
rsync -av canti/ utente@canti.local:~/canti-in-chiesa/canti/
```

### 3. Installazione automatica

Sul Pi:

```sh
cd ~/canti-in-chiesa
sh deploy/install.sh
sudo reboot
```

Lo script:

1. crea `.env` chiedendo il **codice di accesso** e il nome della parrocchia;
2. installa e avvia il servizio `canti.service`, che riavvia il server se si blocca e lo fa partire all'accensione. Il servizio ha solo il permesso di aprire la porta 80 (`CAP_NET_BIND_SERVICE`), non gira come root;
3. aggiunge `deploy/kiosk.sh` a `~/.config/labwc/autostart`. Lo script aspetta il server e apre Chromium in modalità kiosk (tutto schermo, senza barre) sulla pagina di proiezione, e lo riapre se si chiude;
4. abilita l'accesso automatico al desktop e disattiva lo spegnimento dello schermo per inattività.

Dopo il riavvio il proiettore mostra lo schermo **Logo** con il nome della parrocchia: il sistema è pronto.

### 4. Collegarsi dal telefono

1. Collegare il telefono alla stessa rete Wi-Fi del Pi.
2. Aprire `http://canti.local/`. Se `.local` non funziona, come capita su alcuni Android, usare l'IP mostrato alla fine dell'installazione, ad esempio `http://192.168.1.50/`. Conviene fissare quell'IP con una prenotazione DHCP sul router.
3. Inserire il codice: il dispositivo resta autorizzato per un anno. Cambiando `ACCESS_CODE` nel `.env` e riavviando il servizio, tutti i dispositivi devono rifare l'accesso.
4. Installare l'app:
   - **iPhone/iPad (Safari)**: Condividi → *Aggiungi alla schermata Home*. Funziona anche senza HTTPS e l'app si apre a schermo pieno.
   - **Android (Chrome)**: menu ⋮ → *Installa app*. Questa voce compare solo con HTTPS (punto 5). In HTTP c'è solo *Aggiungi a schermata Home*, che crea una scorciatoia che si apre nel browser: funziona comunque, ma non è un'app installata e non va offline.

### 5. HTTPS (consigliato, necessario per installare la PWA su Android)

I browser permettono service worker e installazione delle PWA solo su HTTPS (o su `localhost`). In una rete locale il modo più semplice è **mkcert**, che crea una piccola autorità di certificazione privata:

```sh
# sul Pi
sudo apt install -y mkcert libnss3-tools
cd ~/canti-in-chiesa && mkdir -p certs
mkcert -install        # fa fidare anche il Chromium del Pi
mkcert -cert-file certs/cert.pem -key-file certs/key.pem canti.local localhost 127.0.0.1 $(hostname -I)
```

Nel `.env`:

```ini
CANTI_PORT=443
TLS_CERT=certs/cert.pem
TLS_KEY=certs/key.pem
```

Poi `sudo systemctl restart canti` e `sudo reboot`. `kiosk.sh` passa da solo a `https`.

Su ogni telefono va installato **una volta** il certificato radice, `rootCA.pem`, che si trova nella cartella indicata da `mkcert -CAROOT`. Copiarlo sul telefono (mail, cavo o chiavetta) e:

- **Android**: Impostazioni → Sicurezza → Altre impostazioni → Crittografia e credenziali → *Installa un certificato* → *Certificato CA*;
- **iOS**: aprire il file → Impostazioni → *Profilo scaricato* → Installa; poi Impostazioni → Generali → Info → *Attendibilità certificati* → attivare mkcert.

Ora `https://canti.local/` si apre senza avvisi e Chrome propone *Installa app*.

> Il file `rootCA-key.pem` nella cartella CAROOT è la chiave dell'autorità: non va copiato sui telefoni né condiviso.

### 6. Se in chiesa non c'è Wi-Fi: il Pi crea la sua rete

```sh
sudo nmcli device wifi hotspot ifname wlan0 ssid CantiChiesa password "unaPasswordLunga"
sudo nmcli connection modify Hotspot connection.autoconnect yes connection.autoconnect-priority 100
```

I telefoni si collegano alla rete `CantiChiesa` e aprono `http://10.42.0.1/`. Per usare HTTPS, includere `10.42.0.1` nel comando `mkcert` del punto 5. In modalità hotspot il Wi-Fi del Pi non accede a internet, ma non serve: canti, font e app sono tutti in locale.

### 7. Il proiettore

- **Risoluzione**: il Pi la sceglie in base al proiettore. Per forzarla: menu Preferenze → *Screen Configuration*, oppure `wlr-randr` (ad esempio `wlr-randr --output HDMI-A-1 --mode 1920x1080`). Il testo si adatta da solo a qualsiasi risoluzione.
- **Bordi tagliati**: se il proiettore taglia i bordi, usare la sua funzione di overscan, oppure ridurre la dimensione del testo dall'app (A−).
- **Nero tra un canto e l'altro**: lo schermo *Nero* lascia il segnale HDMI attivo. È la scelta più affidabile, perché il proiettore non perde la sorgente.
- **Accendere e spegnere il proiettore dall'app (HDMI-CEC)**: se il proiettore supporta CEC, installare `sudo apt install v4l-utils`, verificare con `cec-ctl -d /dev/cec0 --playback -S` e provare `deploy/display-cec.sh off` / `on`. Se funziona, nel `.env`:

  ```ini
  DISPLAY_ON_COMMAND=/home/utente/canti-in-chiesa/deploy/display-cec.sh on
  DISPLAY_OFF_COMMAND=/home/utente/canti-in-chiesa/deploy/display-cec.sh off
  ```

  In Regia compaiono i pulsanti *Accendi/Spegni*. Molti videoproiettori non supportano CEC: in quel caso restano schermo Nero e telecomando del proiettore.

### 8. Uscire dalla proiezione e tornare al desktop

In modalità kiosk Chromium occupa tutto lo schermo e, se lo si chiude, si riapre da solo dopo due secondi. Per usare il Raspberry come un normale computer (cambiare la risoluzione, collegarsi a un'altra rete Wi-Fi, aggiornare il sistema) c'è il comando `kiosk`:

```sh
kiosk stop      # chiude la proiezione: compare il desktop del Raspberry
kiosk start     # riapre la proiezione a tutto schermo
kiosk status    # dice se la proiezione è attiva
```

Si può lanciare in due modi:

- **Dal Pi, con tastiera collegata**: `Ctrl+Alt+T` apre un terminale sopra la proiezione; scrivere `kiosk stop` e premere Invio.
- **Da un altro computer**, via SSH: `ssh utente@canti.local kiosk stop` (e poi `kiosk start` allo stesso modo).

Cosa tenere presente:

- `kiosk stop` chiude solo il browser: il server resta acceso e i telefoni restano collegati. Possono continuare a preparare le scalette, ma sul proiettore non compare nulla finché non si dà `kiosk start`.
- Al riavvio successivo del Pi la proiezione riparte comunque da sola, anche se era stata fermata.
- Il comando è installato da `deploy/install.sh` come collegamento `/usr/local/bin/kiosk` → `deploy/kiosk-ctl.sh`. Su un'installazione precedente si aggiunge con:

  ```sh
  sudo ln -sf ~/canti-in-chiesa/deploy/kiosk-ctl.sh /usr/local/bin/kiosk
  ```

### 9. Manutenzione

```sh
sudo systemctl status canti        # stato del server
journalctl -u canti -f             # log in tempo reale
sudo systemctl restart canti       # dopo aver cambiato il .env
kiosk stop                         # torna al desktop del Pi (punto 8)
```

- **La pagina di proiezione è bloccata o vecchia**: Regia → *Ricarica* (pagina di proiezione).
- **Codice dimenticato**: è in `~/canti-in-chiesa/.env`.
- **Backup delle scalette**: copiare `data/celebrazioni.json`.
- **Aggiornare canti e app da GitHub**: in Regia → Proiettore → *Aggiornamenti*. L'app scarica l'elenco delle novità e, con *Installa*, esegue `git pull` sul Pi. I canti nuovi compaiono subito. Se cambia il programma (`server.py`) il server si riavvia da solo in pochi secondi e la proiezione torna allo schermo Logo: meglio non farlo durante una celebrazione. Serve una connessione a internet, quindi non funziona in modalità hotspot (punto 6). Le modifiche fatte a mano sul Pi non vengono mai sovrascritte: se sono in conflitto, l'aggiornamento si ferma con un messaggio. Se cambiano i file in `deploy/`, rieseguire `sh deploy/install.sh`.
- **Aggiornare a mano**: `cd ~/canti-in-chiesa && git pull && sudo systemctl restart canti`. Senza git, ricopiare i file (punto 2) e riavviare il servizio. Le app installate si aggiornano alla successiva apertura.
- **Compare la barra del desktop sopra la proiezione**: verificare che Chromium parta da `kiosk.sh` (opzione `--kiosk`) e non da un'altra voce di autostart. Su vecchie installazioni Bookworm con **Wayfire** al posto di labwc, aggiungere in `~/.config/wayfire.ini`:

  ```ini
  [autostart]
  canti = /home/utente/canti-in-chiesa/deploy/kiosk.sh
  ```

## API

Tutte le chiamate (tranne `/api/login` e `/api/health`) richiedono il cookie ottenuto con il codice, oppure l'header `Authorization: Bearer <token>`. Il token è lo SHA-256 di `canti-in-chiesa:<codice>`.

| Metodo | Percorso | Descrizione |
|---|---|---|
| POST | `/api/login` `{code}` | Imposta il cookie di accesso |
| GET | `/api/songs` | Elenco dei canti (titolo, tag, prima riga) |
| GET | `/api/songs/<id>` | Canto con le strofe |
| GET/POST | `/api/celebrations` | Elenco / creazione `{name, date, songs: [id…]}` |
| GET/PUT/DELETE | `/api/celebrations/<id>` | Lettura / modifica / eliminazione |
| GET | `/api/state?since=<versione>` | Stato del proiettore (long-poll: risponde al primo cambiamento) |
| POST | `/api/control` | Comandi, vedi sotto |
| GET | `/api/version` | Versione installata (commit git) |
| POST | `/api/update/check` | `git fetch` ed elenco degli aggiornamenti disponibili |
| POST | `/api/update/apply` | `git merge --ff-only`; riavvia il server se cambia codice Python |

Comandi `POST /api/control`:

```jsonc
{"action": "project", "song": "adeste-fideles", "stanza": 0, "celebration": "<id>", "position": 0}
{"action": "next"} / {"action": "prev"}                 // strofa
{"action": "stanza", "index": 3}
{"action": "nextSong"} / {"action": "prevSong"}         // nella scaletta attiva
{"action": "celebration", "id": "<id>|null"}
{"action": "screen", "value": "lyrics|black|logo"}
{"action": "settings", "settings": {"scale": 1.1, "showTitle": true, "showCounter": true, "uppercase": false}}
{"action": "display", "on": true}                        // esegue DISPLAY_ON/OFF_COMMAND
{"action": "reload"} / {"action": "stop"}
```
