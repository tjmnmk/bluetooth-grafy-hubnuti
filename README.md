# Grafy hubnutí

Sbírá vážení z Xiaomi Mi Scale 2 a tréninky z pásu Urevo SpaceWalk 3S (BLE/FTMS)
do SQLite a generuje statický `www/data.json`, který servíruje nginx spolu s
`index.html`, `style.css` a `app.js`.

```
collector/   BLE sběr (bleak) -> SQLite -> www/data.json (zápis přes .tmp + rename)
www/         statický web, grafy přes Chart.js 4.6.3 (lokálně ve www/vendor/, MIT), bez CDN
deploy/      nginx vhost a systemd služba
tools/       diagnostika pásu (probe_treadmill.py)
tests/       testy bez Bluetooth
```

## Jak to funguje

- **Váha:** pasivně se poslouchají reklamy. Ukládá se jen ustálená hodnota, jednou na vážení.
  Vážení lišící se o víc než 10 kg od posledního platného se uloží s `invalid = 1`
  a do webu se neexportuje.
- **Pás:** jakmile se objeví v reklamách (je zapnutý a nikdo k němu není připojený),
  collector se připojí a odebírá Treadmill Data. Trénink = jedno zapnutí pásu
  (čítače se nulují až vypnutím, pauza trénink nepřeruší). Do DB se zapisuje průběžně
  každých 10 s a při zastavení pásu.
- **Export:** hned po vážení a po odpojení pásu, během tréninku nejvýš jednou za 30 s.

## Instalace (na RPi)

```sh
sudo usermod -aG bluetooth grafy-vaha     # pokud uživatel ve skupině ještě není
```

Ruční spuštění / test:

```sh
python -m collector run --db data/grafy.sqlite --www www --scale-mac C8:0F:10:C7:8B:3E
python -m collector export --db data/grafy.sqlite --www www   # jen přegenerovat JSON
```

Volitelně `--treadmill-mac 54:50:00:0D:E5:23`, jinak se pás hledá podle jména `URTM*`.
`-v` před `run` zapne ladicí výpis.

### systemd

Zkopíruj `deploy/grafy-collector.service` do `/etc/systemd/system/` a:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now grafy-collector
journalctl -u grafy-collector -f
```

### nginx

`deploy/nginx-vhost-grafy-hubnuti.conf` je vhost (server blok), ne hlavní konfigurace:

```sh
sudo cp deploy/nginx-vhost-grafy-hubnuti.conf /etc/nginx/sites-available/grafy-hubnuti
sudo ln -s /etc/nginx/sites-available/grafy-hubnuti /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

Když je repo v domovském adresáři, nginx (`www-data`) potřebuje průchod:
`chmod o+x /home/grafy-vaha` (a čitelné `www/`, což s výchozí umask je).

### Ikona a instalace na plochu

Ikona je ve `www/icon.svg` (pro Android navíc `www/icon-maskable.svg`). Manifest je
`www/manifest.webmanifest`. iOS a některé launchery chtějí PNG. To se vygeneruje
jednou (stačí jakýkoli stroj s `librsvg2-bin`) a commitne se:

```sh
cd www
rsvg-convert -w 180 -h 180 icon-maskable.svg -o apple-touch-icon.png   # iOS si rohy zaoblí sám
rsvg-convert -w 192 -h 192 icon.svg -o icon-192.png
rsvg-convert -w 512 -h 512 icon.svg -o icon-512.png
rsvg-convert -w 512 -h 512 icon-maskable.svg -o icon-maskable-512.png
```

- **iPhone (Safari):** Sdílet → Přidat na plochu. Funguje i přes http, otevírá se bez lišty prohlížeče.
- **Android (Chrome):** přes http jde jen „Přidat na plochu“ jako zástupce. Plnohodnotná
  instalace (samostatné okno) vyžaduje HTTPS, např. přes Tailscale (`tailscale serve`)
  nebo reverzní proxy s certifikátem.

## Testy

```sh
python3 -m unittest discover -s tests -t .
```
