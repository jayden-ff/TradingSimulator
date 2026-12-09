# TradingSimulator – Player 1 vs. Player 2

Einfache Single-Page-Web-App (kein Build-Schritt, läuft direkt auf GitHub Pages).
Fake-Geld, echte Kurse – wer macht mehr draus?

## Start

Einfach `index.html` im Browser öffnen oder das Repo auf GitHub Pages
veröffentlichen (Settings → Pages → Branch `main`, Ordner `/ (root)`).

## Spielregeln

- Jeder Spieler startet mit **10.000 € Fake-Geld**.
- Spielerwechsel oben auf der Seite (Player 1 / Player 2). Jeder hat sein
  eigenes Depot, gespeichert im Browser (localStorage).
- Handelbar:
  - Aktien: Apple (AAPL), Tesla (TSLA), Nvidia (NVDA), Telekom (DTE.DE), SAP (SAP.DE)
  - Krypto: Bitcoin (BTC), Ethereum (ETH), Solana (SOL)
- Aktien werden nur in ganzen Stücken gehandelt, Krypto in Bruchteilen
  (0,01-Schritte, z. B. 0,05 BTC; Komma oder Punkt als Dezimaltrennzeichen).
- Fehler (zu wenig Cash, kein Bestand, ungültige Stückzahl) und erfolgreiche
  Trades werden als Meldung direkt in der Seite angezeigt (keine Pop-ups).
- Die Rangliste vergleicht den Gesamtwert (Cash + Depotwert) beider Spieler.
- Gemeinsames Trade-Log für beide Spieler: jeder Eintrag mit Spielername
  (Player 1 / Player 2) und Zeit, neueste zuerst.
- „Eigenes Depot zurücksetzen (nur aktiver Spieler)“ setzt nur den aktiven
  Spieler wieder auf 10.000 €.

## Funktionen

- **Portfolio-Verlauf:** Der Gesamtwert beider Spieler wird bei jeder
  Kursaktualisierung (höchstens ein Punkt pro Minute) im Browser gespeichert
  und als Linien-Chart angezeigt (eigenes SVG, keine Bibliothek). Bei mehr als
  600 Punkten werden ältere Punkte ausgedünnt. Die Y-Achse zeigt mindestens
  ±25 € um das Startkapital, damit Cent-Änderungen nicht riesig wirken; ohne
  jede Wertänderung erscheint ein Hinweis.
- **Kursverlauf pro Asset:** Klick auf einen Asset-Namen öffnet einen
  Preis-Chart (24 Std. / 7 Tage / 30 Tage).
  - Krypto: echte Verlaufswerte über CoinGecko
    (`/coins/{id}/market_chart?vs_currency=eur&days=N`), 5 Minuten gecacht.
  - Aktien: simulierter Verlauf aus den Fallback-Daten (deterministischer
    Random Walk, der beim aktuellen Fallback-Preis endet) – klar als
    „keine echten Kurse“ gekennzeichnet. Ist CoinGecko nicht erreichbar,
    gilt das auch für Krypto.
- **Suche/Filter:** Suchfeld über der Markttabelle filtert nach Name oder
  Kürzel (Groß-/Kleinschreibung egal), zusätzlich Filter Alle / Aktien / Krypto.
- **Marktübersicht (ohne Nachrichten):** Kacheln mit Kurs und
  24-Stunden-Veränderung aller Assets sowie Top 3 Tagesgewinner und
  Tagesverlierer. Krypto-Werte kommen echt von CoinGecko
  (`include_24hr_change`), Aktien-Werte sind aus dem Fallback-Verlauf
  simuliert und mit * markiert. Klick auf ein Asset öffnet dessen Kursverlauf.
- **Mobiles Layout:** Unter 700 px Breite wird die Markttabelle zu Karten
  (Kurs, Bestand, Wert, große Kauf-/Verkaufsbuttons), Abstände und Schriften
  werden kompakter, Charts zeichnen sich in der echten Pixelbreite neu (auch
  beim Drehen des Geräts), Eingabefelder nutzen 16 px gegen den iOS-Auto-Zoom.
- **Spiel zurücksetzen:** Button „Gesamtes Spiel zurücksetzen (beide Spieler)“
  am Seitenende setzt nach einer Sicherheitsabfrage Guthaben, Portfolios, Trade-Logs und
  Verläufe beider Spieler auf den Start (10.000 €) zurück. Beide Resets
  bestätigen zweistufig direkt in der Seite (kein confirm()-Pop-up):
  „Wirklich zurücksetzen?“ → „Ja, zurücksetzen“ oder „Abbrechen“.

## Kurse (Live-Preise)

- **Krypto:** CoinGecko Simple Price API (`api.coingecko.com`, EUR, kein Key nötig).
  Erlaubt CORS, funktioniert auf GitHub Pages.
- **Aktien:** Stooq CSV (`stooq.com/q/l/`, Schlusskurse). US-Kurse (USD) werden
  mit dem Tageskurs der Frankfurter API (`api.frankfurter.app`) nach EUR
  umgerechnet (Fallback 0,92 €/US-$).
- Kurse aktualisieren sich alle **60 Sekunden**, plus Button „Jetzt aktualisieren“.

## Einschränkungen bei den Live-Preisen (wichtig)

- **Stooq ist Stand 09.12.2026 per Browser-Fetch praktisch blockiert:**
  `q/l/` liefert ein 404-HTML, `q/d/l/` verlangt eine JavaScript-Bot-Prüfung.
  Der Aktien-Abruf schlägt daher fast immer fehl und die App zeigt die
  **Fallback-Preise** (feste Werte in `app.js`, Stand 09.12.2026: AAPL 325 €,
  TSLA 335 €, NVDA 120 €, DTE.DE 26 €, SAP.DE 191 €) und meldet das in der
  Statuszeile („Fallback-Preise bei: …“). Die App bleibt trotzdem voll
  spielbar, aber Aktienkurse bewegen sich dann nicht live. Eine kostenlose,
  keylose Aktien-API mit CORS gibt es praktisch nicht (Yahoo Finance blockt
  ebenfalls / liefert 429). Wer echte Live-Aktienkurse will, braucht einen
  API-Key (z. B. Finnhub, Twelve Data, Alpha Vantage) und müsste `fetchStocks()`
  in `app.js` entsprechend umbauen.
- **Simulierte Kursdrift für Aktien:** Damit Aktien trotzdem Gewinn oder
  Verlust bringen können, laufen die Fallback-Preise als langsamer,
  deterministischer Random Walk (Schritt pro Stunde, Seed = Symbol + Stunde,
  max. ±0,3 %/Stunde, leichter Zug zurück zum Fallback-Preis, dazwischen
  linear interpoliert; Start 09.12.2026 00:00 UTC beim Fallback-Preis). Alle
  Geräte sehen zur selben Zeit denselben Preis. Kursverlauf, Marktübersicht
  und Tagesänderung nutzen dieselbe Drift; alles ist als simuliert (*)
  gekennzeichnet.
- **CoinGecko Free:** ohne Key, Ratenlimit ca. 10–30 Anfragen/Minute. Bei
  60-Sekunden-Intervall kein Problem, bei vielen Spielern gleichzeitig kann
  der Abruf kurzzeitig fehlschlagen – dann greift ebenfalls der Fallback.
  Getestet am 09.12.2026: BTC 44.678 €, ETH 1.328,45 €, SOL 55,93 € – live.
- Alle Depots liegen nur im jeweiligen Browser (localStorage) – es gibt
  (noch) keinen Server / kein gemeinsames Konto. Wer auf einem anderen Gerät
  spielt, startet dort bei 10.000 €.

## Dateien

- `index.html` – Seite (Deutsch)
- `style.css` – Design
- `app.js` – Logik, Kurse, Depot, Rangliste
- `README.md` – diese Datei
