// TradingSimulator – vier feste Spiel-Konten mit Login
// Fake-Geld (10.000 € Startkapital pro Spieler), echte Kurse wo möglich.
// Krypto: CoinGecko Simple Price API (EUR). Aktien: Yahoo Finance über eine
// Quellen-Kette mit CORS-Proxy (siehe „Live-Aktienkurse“ weiter unten). Ist
// keine Quelle erreichbar, laufen die Aktien als simulierter Fallback (Drift).
// Fallback-Preise: Stand 09.12.2026 (Krypto live von CoinGecko, Aktien aus
// Finnhub/Bitpanda-Kursen desselben Tages, USD→EUR ca. 0,92).

const START_CAPITAL = 10000;
const STORAGE_KEY = "trading-simulator-v1";
const HISTORY_MIN_GAP_MS = 60 * 1000; // höchstens ein Verlaufspunkt pro Minute
const HISTORY_MAX_POINTS = 600;        // danach werden ältere Punkte ausgedünnt

const ASSETS = [
  { symbol: "AAPL",   name: "Apple",    type: "stock", fallback: 325 },
  { symbol: "TSLA",   name: "Tesla",    type: "stock", fallback: 335 },
  { symbol: "NVDA",   name: "Nvidia",   type: "stock", fallback: 120 },
  { symbol: "DTE.DE", name: "Telekom",  type: "stock", fallback: 26 },
  { symbol: "SAP.DE", name: "SAP",      type: "stock", fallback: 191 },
  { symbol: "BTC",    name: "Bitcoin",  type: "crypto", coingecko: "bitcoin",  fallback: 44678 },
  { symbol: "ETH",    name: "Ethereum", type: "crypto", coingecko: "ethereum", fallback: 1328 },
  { symbol: "SOL",    name: "Solana",   type: "crypto", coingecko: "solana",   fallback: 56 },
];

// Vier feste Spiel-Konten. Im Code stehen nur SHA-256-Hashes der Passwörter,
// nie die Passwörter selbst. Das ist ein Spiel-Login für Fake-Geld und keine
// echte Sicherheit: Hashes kurzer Passwörter lassen sich leicht erraten, und
// alles läuft nur im Browser (localStorage).
const ACCOUNTS = {
  jayden:   { label: "Jayden",         color: "#60a5fa", hash: "7c3cc94dd0870a2cddd7e9fadc897c5b1e48a9e21b96aa754b34e38c062d1466" },
  mohammed: { label: "Mohammed",       color: "#f59e0b", hash: "ae6d72c21ce45df788247ae1182e80063b4c6378bb372d288745f4ba21ddccc6" },
  shmub:    { label: "shmub",          color: "#a78bfa", hash: "52c1247ea5743bfe1e04cc9faeea1121f84d379959dca5d419fb124a70f73a0f", note: "Jaydens Assistent" },
  muse:     { label: "Mohammeds Muse", color: "#f472b6", hash: "30a41e0b8558f308f61a913de07c9f3623e6466868b4a1e61b2e23eecdfb520f", note: "Mos Assistent" },
};
const SESSION_KEY = "trading-simulator-session"; // angemeldetes Konto (nur für diesen Tab)

let prices = {};          // symbol -> { price, live: bool, simulated?: bool }

// ---------- Simulierte Aktien-Drift (Fallback) ----------
// Nur aktiv, wenn keine Live-Quelle für Aktien erreichbar ist. Statische Preise
// würden sich nie bewegen, deshalb bekommt jeder Aktien-Fallbackpreis einen langsamen, deterministischen
// Random Walk: ein kleiner Schritt pro Stunde (Seed = Symbol + Stunde),
// dazwischen linear interpoliert. Alle Geräte sehen zur selben Zeit denselben
// Preis. Ein leichter Zug zurück zum Fallback-Preis verhindert, dass der Kurs
// über Monate davonläuft. Ausgangspunkt: Fallback-Preis am 09.12.2026 00:00 UTC.
const SIM_ANCHOR_HOUR = Math.floor(Date.UTC(2026, 11, 9) / 3600000);
const SIM_HOURLY_VOL = 0.003;   // max. ±0,3 % pro Stunde
const SIM_REVERSION = 0.002;    // Zug zurück zum Fallback-Preis
const simCache = {};            // symbol -> { [stunde]: preis }

function simStep(asset, hour) {
  const rnd = seededRandom(asset.symbol + "|" + hour);
  return (rnd() - 0.5) * 2 * SIM_HOURLY_VOL;
}

function simPriceAtHour(asset, hour) {
  const c = simCache[asset.symbol] || (simCache[asset.symbol] = { [SIM_ANCHOR_HOUR]: asset.fallback });
  if (c[hour] != null) return c[hour];
  const dir = hour > SIM_ANCHOR_HOUR ? 1 : -1;
  // vom nächstgelegenen bekannten Punkt aus weiterlaufen
  let h = hour - dir;
  while (c[h] == null) h -= dir;
  let p = c[h];
  while (h !== hour) {
    if (dir > 0) {
      h += 1;
      p = p * (1 + simStep(asset, h) + SIM_REVERSION * Math.log(asset.fallback / p));
    } else {
      // vor dem Startpunkt (nur für Charts): rückwärts, ebenfalls mit Zug zum Fallback-Preis
      p = p * (1 - simStep(asset, h) + SIM_REVERSION * Math.log(asset.fallback / p));
      h -= 1;
    }
    c[h] = p;
  }
  return p;
}

function simPrice(asset, t = Date.now()) {
  const x = t / 3600000, h = Math.floor(x), f = x - h;
  const a = simPriceAtHour(asset, h), b = simPriceAtHour(asset, h + 1);
  return a + (b - a) * f;
}
let state = loadState();
// Angemeldetes Konto: erst nach Login gesetzt; bleibt bei Reload im selben Tab erhalten
let currentPlayer = ACCOUNTS[sessionStorage.getItem(SESSION_KEY)] ? sessionStorage.getItem(SESSION_KEY) : null;

function defaultPlayer() {
  return { cash: START_CAPITAL, holdings: {}, log: [], history: [{ t: Date.now(), v: START_CAPITAL }] };
}

function loadState() {
  let s = { players: {} };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.accounts) s = { players: {}, ...parsed, players: parsed.players || {} };
      else if (parsed && parsed.players) s = { players: {}, legacy: parsed.players }; // alter Stand, wird beim Login übernommen
    }
  } catch (e) { /* kaputter Stand -> neu anfangen */ }
  s.accounts = true;
  for (const id of Object.keys(ACCOUNTS)) if (!s.players[id]) s.players[id] = defaultPlayer();
  // Alten Stand (Player 1 / Player 2) einmalig übernehmen: Player 1 -> Jayden, Player 2 -> Mohammed
  if (s.legacy) {
    const old = s.legacy;
    const keys = Object.keys(old);
    const p1 = old.p1 || old[keys[0]], p2 = old.p2 || old[keys[1]];
    if (p1) s.players.jayden = p1;
    if (p2) s.players.mohammed = p2;
    delete s.legacy;
    s.migratedAt = Date.now();
  }
  return s;
}

// Ältere Stände ohne Verlauf ergänzen, alte Log-Texte in { t, text } umwandeln
function parseOldLogTime(entry) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}),\s*(\d{1,2}):(\d{2}):(\d{2})/.exec(entry);
  return m ? new Date(+m[3], m[2] - 1, +m[1], +m[4], +m[5], +m[6]).getTime() : 0;
}
function migrateState() {
  for (const p of Object.values(state.players)) {
    if (!Array.isArray(p.history)) p.history = [];
    if (!Array.isArray(p.log)) p.log = [];
    p.log = p.log.map(e => typeof e === "string"
      ? { t: parseOldLogTime(e), text: e.replace(/^.*? Uhr – /, "") }
      : e);
  }
}
migrateState();

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function fmtEUR(n) {
  return n.toLocaleString("de-DE", { style: "currency", currency: "EUR" });
}

function fmtPrice(n) {
  return n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

function player() { return state.players[currentPlayer]; }

function holdingsValue(p) {
  return Object.entries(p.holdings).reduce((sum, [sym, qty]) => {
    const price = (prices[sym] && prices[sym].price) || ASSETS.find(a => a.symbol === sym).fallback;
    return sum + qty * price;
  }, 0);
}

function totalValue(p) { return p.cash + holdingsValue(p); }

// ---------- Kurse ----------

async function fetchCrypto() {
  const ids = ASSETS.filter(a => a.type === "crypto").map(a => a.coingecko).join(",");
  const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=eur&include_24hr_change=true`);
  if (!res.ok) throw new Error("CoinGecko HTTP " + res.status);
  const data = await res.json();
  for (const a of ASSETS.filter(x => x.type === "crypto")) {
    if (data[a.coingecko] && data[a.coingecko].eur) {
      const ch = data[a.coingecko].eur_24h_change;
      prices[a.symbol] = { price: data[a.coingecko].eur, live: true, at: Date.now(), change24h: typeof ch === "number" ? ch : null };
    }
  }
}

// ---------- Live-Aktienkurse (Yahoo Finance über eine Quellen-Kette) ----------
// Getestet am 09.12.2026 im Browser (Origin jayden-ff.github.io):
// - Yahoo Finance direkt: liefert Daten, aber ohne CORS-Header -> im Browser geblockt.
// - Stooq, Nasdaq-API, EODHD-Demo, Börse Frankfurt, Lang & Schwarz, Tradegate:
//   ohne CORS-Header bzw. CORS-Prüfung / Bot-Schutz -> im Browser nicht nutzbar.
// - Yahoo über den CORS-Proxy api.allorigins.win: funktioniert ohne API-Schlüssel,
//   ist aber wackelig (oft 500/522, Antwortzeit 2-20 s).
// Deshalb: Kette aus mehreren Wegen, der erste funktionierende gewinnt; Symbole,
// die eine Quelle nicht liefert, werden bei der nächsten Quelle nachgefragt.
// Nur wenn keine Quelle Kurse liefert, bleibt der simulierte Fallback (Drift).

const YAHOO_SYMBOL = { "AAPL": "AAPL", "TSLA": "TSLA", "NVDA": "NVDA", "DTE.DE": "DTE.DE", "SAP.DE": "SAP.DE" };
const STOCK_SOURCES = [
  { name: "Yahoo Finance", url: u => u },
  { name: "Yahoo Finance via allorigins", url: u => "https://api.allorigins.win/raw?url=" + encodeURIComponent(u) },
  { name: "Yahoo Finance via allorigins", url: u => "https://api.allorigins.win/get?url=" + encodeURIComponent(u), unwrap: j => JSON.parse(j.contents) },
  { name: "Yahoo Finance via codetabs", url: u => "https://api.codetabs.com/v1/proxy/?quest=" + encodeURIComponent(u) },
];
const STOCK_TIMEOUT_MS = 20000;   // allorigins antwortet teils erst nach 15 s
const STOCK_MIN_INTERVAL_MS = 110 * 1000; // Proxy-Limits schonen: höchstens alle ~2 Minuten
const LIVE_MAX_AGE_MS = 15 * 60 * 1000;   // so lange gilt ein Kurs als „live“
const LAST_REAL_MAX_AGE_MS = 24 * 3600 * 1000; // danach: letzter echter Kurs statt Simulation
const QUOTES_KEY = "trading-simulator-quotes-v1"; // letzte echte Aktienkurse (überlebt Reload)
const STOCK_RETRY_MS = 20 * 1000;         // nach Fehlschlag schneller erneut versuchen
let eurPerUsd = 0.92;                      // wird über frankfurter aktualisiert
let preferredSource = 1;                   // zuletzt erfolgreiche Quelle zuerst probieren
let lastStockFetch = 0;
// symbol -> { price (EUR), change24h, at, marketTime, source }
const stockQuotes = (() => {
  try { return JSON.parse(localStorage.getItem(QUOTES_KEY)) || {}; } catch (e) { return {}; }
})();

async function fetchWithTimeout(url, ms = STOCK_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { signal: ctrl.signal, cache: "no-store" }); }
  finally { clearTimeout(timer); }
}

// Holt eine Yahoo-URL über die Quellen-Kette. check(json) muss true liefern,
// sonst gilt die Quelle als fehlgeschlagen. Gibt { json, source } zurück.
async function fetchYahoo(yahooUrl, check = () => true) {
  const order = [preferredSource, ...STOCK_SOURCES.keys()].filter((v, i, a) => a.indexOf(v) === i);
  let lastErr;
  for (const idx of order) {
    const src = STOCK_SOURCES[idx];
    try {
      const res = await fetchWithTimeout(src.url(yahooUrl));
      if (!res.ok) throw new Error(`${src.name}: HTTP ${res.status}`);
      let json = await res.json();
      if (src.unwrap) json = src.unwrap(json);
      if (!check(json)) throw new Error(`${src.name}: unerwartetes Antwortformat`);
      preferredSource = idx;
      return { json, source: src.name };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("Keine Aktien-Quelle erreichbar");
}

async function fetchFx() {
  for (const u of ["https://api.frankfurter.dev/v1/latest?from=USD&to=EUR", "https://api.frankfurter.app/latest?from=USD&to=EUR"]) {
    try {
      const fx = await fetchWithTimeout(u, 8000);
      const fxData = await fx.json();
      if (fxData.rates && fxData.rates.EUR) { eurPerUsd = fxData.rates.EUR; return; }
    } catch (e) { /* nächste Adresse probieren, sonst bleibt der letzte Kurs */ }
  }
}

function toEUR(value, currency) {
  return currency === "USD" ? value * eurPerUsd : value;
}

async function fetchStocks() {
  if (Date.now() - lastStockFetch < STOCK_MIN_INTERVAL_MS) return;
  await fetchFx();
  const stocks = ASSETS.filter(a => a.type === "stock");
  let missing = stocks.map(a => a.symbol);
  // Ein Spark-Abruf liefert alle Symbole auf einmal; fehlende Symbole beim nächsten Versuch erneut
  for (let attempt = 0; attempt < 2 && missing.length; attempt++) {
    const url = "https://query1.finance.yahoo.com/v7/finance/spark?interval=5m&range=1d&symbols=" +
      missing.map(s => YAHOO_SYMBOL[s]).join(",") + "&_=" + Date.now();
    let result;
    try {
      result = await fetchYahoo(url, j => j && j.spark && Array.isArray(j.spark.result));
    } catch (e) { console.warn("Aktien-Kurse fehlgeschlagen:", e); break; }
    for (const r of result.json.spark.result) {
      const meta = r.response && r.response[0] && r.response[0].meta;
      const sym = Object.keys(YAHOO_SYMBOL).find(k => YAHOO_SYMBOL[k] === r.symbol);
      if (!sym || !meta || typeof meta.regularMarketPrice !== "number") continue;
      const prev = meta.previousClose || meta.chartPreviousClose;
      const change = typeof meta.regularMarketChangePercent === "number" ? meta.regularMarketChangePercent
        : prev ? (meta.regularMarketPrice - prev) / prev * 100 : null;
      stockQuotes[sym] = {
        price: toEUR(meta.regularMarketPrice, meta.currency),
        change24h: change,
        at: Date.now(),
        marketTime: meta.regularMarketTime ? meta.regularMarketTime * 1000 : null,
        source: result.source,
      };
      missing = missing.filter(s => s !== sym);
    }
  }
  if (missing.length < stocks.length) {
    lastStockFetch = Date.now();
    try { localStorage.setItem(QUOTES_KEY, JSON.stringify(stockQuotes)); } catch (e) { /* egal */ }
  }
  if (missing.length === stocks.length) throw new Error("Keine Live-Quelle für Aktien erreichbar");
}

function fmtTime(t) {
  return new Date(t).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) + " Uhr";
}

// Zustand eines Kurses: "live" (frisch abgerufen), "real" (letzter echter Kurs,
// Abruf gerade nicht erreichbar), "sim" (simulierte Drift) oder "fallback" (fester Wert)
function priceState(a) {
  const pr = prices[a.symbol] || {};
  if (pr.live) return "live";
  if (pr.real) return "real";
  return pr.simulated ? "sim" : "fallback";
}

function sourceShort(src) {
  return (src || "").replace("Yahoo Finance via ", "Yahoo/");
}

// Kennzeichnung pro Asset (Markttabelle)
function priceBadge(a) {
  const pr = prices[a.symbol] || {};
  switch (priceState(a)) {
    case "live": return `<span class="badge live" title="Echter Kurs, abgerufen ${fmtTime(pr.at || Date.now())}">live · ${a.type === "crypto" ? "CoinGecko" : sourceShort(pr.source)}</span>`;
    case "real": return `<span class="badge real" title="Echter Kurs, aber Live-Abruf gerade nicht erreichbar">letzter echter Kurs · ${fmtTime(pr.at)}</span>`;
    case "sim":  return `<span class="badge sim" title="Keine Live-Quelle erreichbar – simulierte Kursdrift, kein echter Kurs">simuliert*</span>`;
    default:     return `<span class="badge sim" title="Fester Fallback-Preis, kein echter Kurs">Fallback*</span>`;
  }
}

function statusText() {
  const now = fmtTime(Date.now());
  const crypto = ASSETS.filter(a => a.type === "crypto"), stocks = ASSETS.filter(a => a.type === "stock");
  const cLive = crypto.filter(a => priceState(a) === "live").length;
  const cPart = cLive === crypto.length ? "Krypto <b class=\"pos\">live</b> (CoinGecko)"
    : cLive ? `Krypto teilweise live (CoinGecko), Fallback* bei ${crypto.filter(a => priceState(a) !== "live").map(a => a.symbol).join(", ")}`
    : "Krypto: CoinGecko nicht erreichbar – Fallback-Preise*";
  const by = st => stocks.filter(a => priceState(a) === st);
  const live = by("live"), real = by("real"), sim = by("sim");
  const parts = [];
  if (live.length === stocks.length) {
    parts.push(`Aktien <b class="pos">live</b> via ${prices[live[0].symbol].source} (abgerufen ${fmtTime(Math.min(...live.map(a => prices[a.symbol].at)))})`);
  } else {
    if (live.length) parts.push(`live via ${prices[live[0].symbol].source}: ${live.map(a => a.symbol).join(", ")}`);
    if (real.length) parts.push(`letzter echter Kurs (Live-Abruf gerade nicht erreichbar, neuer Versuch läuft): ${real.map(a => `${a.symbol} von ${fmtTime(prices[a.symbol].at)}`).join(", ")}`);
    if (sim.length) parts.push(`<b class="neg">simuliert*</b> (keine Live-Quelle erreichbar, keine echten Kurse): ${sim.map(a => a.symbol).join(", ")}`);
    parts[0] = "Aktien " + parts[0];
  }
  return `Stand ${now}. ${cPart}. ${parts.join("; ")}.`;
}

// Aktienpreise setzen: frischer Live-Kurs (< 15 Min.), sonst letzter echter
// Kurs (< 24 Std., als „zuletzt live“ gekennzeichnet), sonst simulierter Fallback
function applyStockPrices() {
  for (const a of ASSETS.filter(x => x.type === "stock")) {
    const q = stockQuotes[a.symbol];
    const age = q ? Date.now() - q.at : Infinity;
    if (age < LAST_REAL_MAX_AGE_MS) {
      prices[a.symbol] = { price: q.price, live: age < LIVE_MAX_AGE_MS, real: true, change24h: q.change24h, source: q.source, at: q.at };
    } else {
      prices[a.symbol] = { price: simPrice(a), live: false, simulated: true };
    }
  }
}

let refreshing = false;
let retryTimer = null;

function showStatus(busy) {
  document.getElementById("price-status").innerHTML = statusText() +
    (busy ? ` <span class="busy">Aktualisierung läuft …</span>` : "");
}

async function refreshPrices() {
  if (refreshing) return;
  refreshing = true;
  showStatus(true);
  try {
    // Krypto sofort anzeigen; der Aktien-Abruf über den Proxy kann bis zu ~20 s pro Quelle dauern
    const cryptoDone = fetchCrypto()
      .catch(e => console.warn("Krypto-Kurse fehlgeschlagen:", e))
      .then(() => { applyStockPrices(); showStatus(true); render(); });
    await Promise.all([cryptoDone, fetchStocks().catch(e => console.warn("Aktien-Kurse fehlgeschlagen:", e))]);
  } finally { refreshing = false; }
  applyStockPrices();
  // Aktien nicht frisch live? Dann bald erneut probieren (Proxy ist wackelig)
  const stockFresh = ASSETS.some(a => a.type === "stock" && prices[a.symbol].live);
  if (!stockFresh && !retryTimer) retryTimer = setTimeout(() => { retryTimer = null; refreshPrices(); }, STOCK_RETRY_MS);
  showStatus(false);
  recordHistory();
  render();
}

// ---------- Portfolio-Verlauf ----------

function recordHistory() {
  const now = Date.now();
  for (const p of Object.values(state.players)) {
    const v = Math.round(totalValue(p) * 100) / 100;
    const last = p.history[p.history.length - 1];
    if (last && now - last.t < HISTORY_MIN_GAP_MS) {
      last.v = v; // innerhalb der Minute nur aktualisieren
      continue;
    }
    p.history.push({ t: now, v });
    if (p.history.length > HISTORY_MAX_POINTS) {
      // ältere Hälfte ausdünnen (jeden zweiten Punkt behalten)
      const half = Math.floor(p.history.length / 2);
      p.history = p.history.slice(0, half).filter((_, i) => i % 2 === 0).concat(p.history.slice(half));
    }
  }
  saveState();
}

// ---------- Charts (einfaches SVG, keine Bibliothek) ----------



function fmtAxisTime(t, spanMs) {
  const d = new Date(t);
  if (spanMs < 36 * 3600 * 1000) return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}

// series: [{ label, color, width, points: [{ t, v }] }], opts: { baseline, valueFmt }
function lineChart(series, opts = {}) {
  // Breite = echte Pixelbreite des Containers, damit die Schrift auf dem
  // Handy nicht winzig skaliert wird.
  const W = Math.round(Math.min(900, Math.max(280, opts.width || 640)));
  const H = W < 500 ? 200 : 240, padL = 70, padR = 12, padT = 12, padB = 28;
  const all = series.flatMap(s => s.points);
  if (all.length < 2) return `<p class="hint">Noch zu wenige Datenpunkte für einen Chart.</p>`;
  const fmt = opts.valueFmt || fmtEUR;
  let tMin = Math.min(...all.map(p => p.t)), tMax = Math.max(...all.map(p => p.t));
  let vMin = Math.min(...all.map(p => p.v)), vMax = Math.max(...all.map(p => p.v));
  if (opts.baseline != null) { vMin = Math.min(vMin, opts.baseline); vMax = Math.max(vMax, opts.baseline); }
  if (tMax === tMin) tMax = tMin + 1;
  if (opts.minSpan && vMax - vMin < opts.minSpan) {
    // Mindest-Spanne: kleine Änderungen (z. B. ein paar Cent) sollen nicht
    // auf die volle Chart-Höhe aufgeblasen werden. Achse um den Startwert.
    const mid = opts.baseline != null ? opts.baseline : (vMax + vMin) / 2;
    vMin = Math.min(vMin, mid - opts.minSpan / 2);
    vMax = Math.max(vMax, mid + opts.minSpan / 2);
  } else {
    if (vMax === vMin) { vMax += Math.abs(vMax) * 0.01 || 1; vMin -= Math.abs(vMin) * 0.01 || 1; }
    const pad = (vMax - vMin) * 0.08; vMin -= pad; vMax += pad;
  }
  const x = t => padL + (t - tMin) / (tMax - tMin) * (W - padL - padR);
  const y = v => padT + (1 - (v - vMin) / (vMax - vMin)) * (H - padT - padB);

  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${opts.ariaLabel || "Chart"}">`;
  for (let i = 0; i <= 4; i++) {
    const v = vMin + (vMax - vMin) * i / 4;
    svg += `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`;
    svg += `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end" class="axis">${fmt(v)}</text>`;
  }
  if (opts.baseline != null) {
    svg += `<line x1="${padL}" x2="${W - padR}" y1="${y(opts.baseline)}" y2="${y(opts.baseline)}" class="baseline"/>`;
  }
  const span = tMax - tMin;
  svg += `<text x="${padL}" y="${H - 8}" class="axis">${fmtAxisTime(tMin, span)}</text>`;
  svg += `<text x="${W - padR}" y="${H - 8}" text-anchor="end" class="axis">${fmtAxisTime(tMax, span)}</text>`;
  for (const s of series) {
    if (!s.points.length) continue;
    const d = s.points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
    svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round"/>`;
  }
  svg += `</svg>`;
  if (series.length > 1) {
    svg += `<div class="legend">` + series.map(s => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join("") + `</div>`;
  }
  return svg;
}

function renderPortfolioChart() {
  if (!currentPlayer) return; // nicht angemeldet
  const series = Object.keys(ACCOUNTS).map(key => ({
    label: ACCOUNTS[key].label + (key === currentPlayer ? " (du)" : ""),
    color: ACCOUNTS[key].color,
    width: key === currentPlayer ? 3 : 1.5,
    points: state.players[key].history,
  }));
  const el = document.getElementById("portfolio-chart");
  // Achse mindestens ±0,25 % (= ±25 €) um das Startkapital
  el.innerHTML = lineChart(series, { baseline: START_CAPITAL, minSpan: START_CAPITAL * 0.005, ariaLabel: "Portfolio-Verlauf beider Spieler", width: el.clientWidth });
  const pts = series.flatMap(s => s.points);
  const maxDiff = pts.reduce((m, p) => Math.max(m, Math.abs(p.v - START_CAPITAL)), 0);
  const hint = document.getElementById("portfolio-flat");
  hint.hidden = !(pts.length >= 2 && maxDiff < 0.01);
}

// ---------- Kursverlauf pro Asset ----------

const CHART_RANGES = [
  { days: 1,  label: "24 Std." },
  { days: 7,  label: "7 Tage" },
  { days: 30, label: "30 Tage" },
];
const assetChartCache = {}; // "id|days" -> { at, points }
let selectedAsset = null;
let selectedDays = 7;
let lastAssetChart = null; // zum Neuzeichnen bei Größenänderung

// Kleiner deterministischer Zufallsgenerator (gleiches Asset + gleicher Tag = gleicher Verlauf)
function seededRandom(seedStr) {
  let h = 2166136261;
  for (const c of seedStr) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return () => {
    h += 0x6D2B79F5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Simulierter Verlauf aus den Fallback-Daten: stündlicher Random Walk über
// 30 Tage, der genau beim aktuellen (Fallback-)Preis endet. Keine echten Kurse!
function fallbackSeries(asset, days) {
  const hourMs = 3600 * 1000;
  if (asset.type === "stock") {
    // gleiche simulierte Drift wie die aktuellen Aktienpreise
    const now = Date.now(), end = Math.floor(now / hourMs) * hourMs;
    const pts = [];
    for (let i = days * 24; i >= 0; i--) pts.push({ t: end - i * hourMs, v: simPriceAtHour(asset, end / hourMs - i) });
    if (now > end) pts.push({ t: now, v: simPrice(asset, now) });
    return pts;
  }
  const end = Math.floor(Date.now() / hourMs) * hourMs;
  const rnd = seededRandom(asset.symbol + new Date(end).toDateString());
  const vol = asset.type === "crypto" ? 0.008 : 0.004;
  const endPrice = (prices[asset.symbol] && prices[asset.symbol].price) || asset.fallback;
  const n = 30 * 24;
  const vals = [endPrice];
  for (let i = 1; i <= n; i++) {
    const r = (rnd() - 0.5) * 2 * vol;
    vals.unshift(vals[0] / (1 + r));
  }
  const pts = vals.map((v, i) => ({ t: end - (n - i) * hourMs, v }));
  return pts.slice(pts.length - (days * 24 + 1));
}

async function cryptoSeries(asset, days) {
  const key = asset.coingecko + "|" + days;
  const cached = assetChartCache[key];
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.points;
  const res = await fetch(`https://api.coingecko.com/api/v3/coins/${asset.coingecko}/market_chart?vs_currency=eur&days=${days}`);
  if (!res.ok) throw new Error("CoinGecko HTTP " + res.status);
  const data = await res.json();
  if (!data.prices || data.prices.length < 2) throw new Error("CoinGecko: keine Verlaufsdaten");
  const points = data.prices.map(([t, v]) => ({ t, v }));
  assetChartCache[key] = { at: Date.now(), points };
  return points;
}

// Echter Aktien-Verlauf über Yahoo Finance (gleiche Quellen-Kette wie die Kurse)
async function stockSeries(asset, days) {
  const key = "yahoo|" + asset.symbol + "|" + days;
  const cached = assetChartCache[key];
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.data;
  const now = Math.floor(Date.now() / 1000);
  const interval = days <= 1 ? "5m" : days <= 7 ? "30m" : "1h";
  // 24 Std. am Wochenende/nachts wäre leer -> mindestens 4 Tage holen und danach kürzen
  const fetchDays = days <= 1 ? 4 : days;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${YAHOO_SYMBOL[asset.symbol]}?interval=${interval}&period1=${now - fetchDays * 86400}&period2=${now}`;
  const { json, source } = await fetchYahoo(url, j => j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].timestamp);
  const res = json.chart.result[0], currency = res.meta.currency;
  const closes = res.indicators.quote[0].close;
  let points = res.timestamp.map((t, i) => ({ t: t * 1000, v: closes[i] }))
    .filter(p => typeof p.v === "number")
    .map(p => ({ t: p.t, v: toEUR(p.v, currency) }));
  if (days <= 1 && points.length) {
    // letzte 24 Handelsstunden-Daten: ab einem Tag vor dem letzten Punkt
    const lastT = points[points.length - 1].t;
    points = points.filter(p => p.t >= lastT - 86400 * 1000);
  }
  if (points.length < 2) throw new Error("Zu wenige Verlaufsdaten");
  const data = { points, source, currency };
  assetChartCache[key] = { at: Date.now(), data };
  return data;
}

function selectAsset(symbol) {
  selectedAsset = ASSETS.find(a => a.symbol === symbol) || null;
  const card = document.getElementById("asset-card");
  card.hidden = !selectedAsset;
  if (!selectedAsset) return;
  renderAssetChart();
  card.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function renderAssetChart() {
  const a = selectedAsset;
  if (!a) return;
  document.getElementById("asset-title").textContent = `Kursverlauf: ${a.name} (${a.symbol})`;
  document.getElementById("asset-ranges").innerHTML = CHART_RANGES.map(r =>
    `<button data-days="${r.days}" class="${r.days === selectedDays ? "active" : ""}">${r.label}</button>`).join("");
  const chartEl = document.getElementById("asset-chart");
  const noteEl = document.getElementById("asset-note");
  const days = selectedDays;
  let points, note;
  if (a.type === "crypto") {
    chartEl.innerHTML = `<p class="hint">Verlauf wird geladen …</p>`;
    try {
      points = await cryptoSeries(a, days);
      note = "Echte Verlaufswerte von CoinGecko (EUR).";
    } catch (e) {
      console.warn("Kursverlauf fehlgeschlagen:", e);
      points = fallbackSeries(a, days);
      note = "CoinGecko nicht erreichbar – simulierter Verlauf aus den Fallback-Daten (keine echten Kurse).";
    }
    if (selectedAsset !== a || selectedDays !== days) return; // inzwischen umgeschaltet
  } else {
    chartEl.innerHTML = `<p class="hint">Verlauf wird geladen …</p>`;
    try {
      const r = await stockSeries(a, days);
      points = r.points;
      note = `Echte Verlaufswerte von ${r.source}${r.currency === "USD" ? " (USD, umgerechnet in EUR)" : " (EUR, Xetra)"}.`;
    } catch (e) {
      console.warn("Aktien-Kursverlauf fehlgeschlagen:", e);
      points = fallbackSeries(a, days);
      note = "Keine Live-Quelle erreichbar – <b>simulierter Verlauf</b> (Fallback-Preis mit simulierter Drift*, keine echten Kurse).";
    }
    if (selectedAsset !== a || selectedDays !== days) return;
  }
  const first = points[0].v, last = points[points.length - 1].v;
  const change = (last - first) / first * 100;
  lastAssetChart = [[{ label: a.name, color: change >= 0 ? "#4ade80" : "#f87171", points }],
    { valueFmt: fmtPrice, ariaLabel: `Kursverlauf ${a.name}` }];
  drawAssetChart();
  noteEl.innerHTML = `<span class="${change >= 0 ? "pos" : "neg"}">${change >= 0 ? "+" : ""}${change.toFixed(2).replace(".", ",")} %</span> im Zeitraum. ${note}`;
}

function drawAssetChart() {
  if (!lastAssetChart || !selectedAsset) return;
  const el = document.getElementById("asset-chart");
  const [series, opts] = lastAssetChart;
  el.innerHTML = lineChart(series, { ...opts, width: el.clientWidth });
}

// ---------- Marktübersicht ----------

// Tagesveränderung in %: Krypto echt (CoinGecko 24h), sonst aus dem
// simulierten Fallback-Verlauf der letzten 24 Stunden.
function dailyChange(a) {
  const pr = prices[a.symbol];
  if (pr && (pr.live || pr.real) && typeof pr.change24h === "number") return { pct: pr.change24h, simulated: false };
  if (a.type === "stock") {
    const now = Date.now(), cur = simPrice(a, now), prev = simPrice(a, now - 24 * 3600 * 1000);
    return { pct: (cur - prev) / prev * 100, simulated: true };
  }
  const s = fallbackSeries(a, 1);
  return { pct: (s[s.length - 1].v - s[0].v) / s[0].v * 100, simulated: true };
}

function fmtPct(n) {
  return (n >= 0 ? "+" : "") + n.toFixed(2).replace(".", ",") + " %";
}

function renderOverview() {
  const rows = ASSETS.map(a => ({ a, price: (prices[a.symbol] || { price: a.fallback }).price, ...dailyChange(a) }));
  const tile = r => `<button class="tile" data-asset="${r.a.symbol}" title="Kursverlauf anzeigen">
      <span class="tile-sym">${r.a.symbol}</span>
      <span class="tile-name">${r.a.name}</span>
      <span class="tile-price">${fmtPrice(r.price)}</span>
      <span class="tile-chg ${r.pct >= 0 ? "pos" : "neg"}">${fmtPct(r.pct)}${r.simulated ? "*" : ""}</span>
    </button>`;
  document.getElementById("overview-grid").innerHTML = rows.map(tile).join("");

  const sorted = [...rows].sort((x, y) => y.pct - x.pct);
  const item = r => `<li><button class="link" data-asset="${r.a.symbol}">${r.a.name}</button> <span class="${r.pct >= 0 ? "pos" : "neg"}">${fmtPct(r.pct)}${r.simulated ? "*" : ""}</span></li>`;
  const gainers = sorted.filter(r => r.pct > 0).slice(0, 3);
  const losers = sorted.filter(r => r.pct < 0).reverse().slice(0, 3);
  document.getElementById("top-gainers").innerHTML = gainers.length ? gainers.map(item).join("") : `<li class="hint">Keine</li>`;
  document.getElementById("top-losers").innerHTML = losers.length ? losers.map(item).join("") : `<li class="hint">Keine</li>`;
}

// ---------- Handeln ----------

// Sichtbare Meldung in der Seite (Spieler-Bereich + über der Markttabelle).
// Bleibt stehen, bis der nächste Trade versucht wird.
function showMessage(text, kind = "error") {
  document.querySelectorAll(".trade-msg").forEach(el => {
    el.textContent = text;
    el.className = "trade-msg " + kind;
    el.hidden = !text;
  });
}

// Stückzahlen: Aktien nur ganze Stücke, Krypto in 0,01-Schritten
const CRYPTO_STEP = 0.01;

function round2(n) { return Math.round(n * 100) / 100; }

function fmtQty(n) {
  return n.toLocaleString("de-DE", { maximumFractionDigits: 2 });
}

// Eingabe als Dezimalzahl lesen, Komma oder Punkt als Dezimaltrennzeichen
function parseQty(raw) {
  const s = String(raw).trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return NaN;
  return parseFloat(s);
}

function trade(symbol, rawQty, side) {
  showMessage("");
  const p = player();
  const price = prices[symbol].price;
  const asset = ASSETS.find(a => a.symbol === symbol);
  let qty = parseQty(rawQty);
  if (!(qty > 0)) { showMessage("Bitte eine gültige Stückzahl über 0 eingeben (z. B. 2 oder 0,05)."); return false; }
  if (asset.type === "crypto") {
    if (Math.abs(qty * 100 - Math.round(qty * 100)) > 1e-6) { showMessage(`Krypto ist nur in 0,01-Schritten handelbar (z. B. 0,01 ${asset.symbol}).`); return false; }
    qty = round2(qty);
  } else if (!Number.isInteger(qty)) {
    showMessage(`Aktien gibt es nur als ganze Stücke – bitte eine ganze Zahl für ${asset.name} eingeben.`); return false;
  }

  if (side === "buy") {
    const cost = qty * price;
    if (cost > p.cash + 1e-9) {
      const maxQty = asset.type === "crypto" ? Math.floor(p.cash / price / CRYPTO_STEP) * CRYPTO_STEP : Math.floor(p.cash / price);
      showMessage(`Kauf nicht möglich: Nicht genug Cash. ${fmtQty(qty)} × ${asset.name} kosten ${fmtEUR(cost)}, ${ACCOUNTS[currentPlayer].label} hat ${fmtEUR(p.cash)} (reicht für höchstens ${fmtQty(maxQty)}).`);
      return false;
    }
    p.cash -= cost;
    p.holdings[symbol] = round2((p.holdings[symbol] || 0) + qty);
    addLog(p, `Kauf: ${fmtQty(qty)} × ${asset.name} zu ${fmtPrice(price)} (${fmtEUR(cost)})`);
    showMessage(`Gekauft: ${fmtQty(qty)} × ${asset.name} für ${fmtEUR(cost)}.`, "ok");
  } else {
    const held = p.holdings[symbol] || 0;
    if (qty > held + 1e-9) { showMessage(held ? `Verkauf nicht möglich: ${ACCOUNTS[currentPlayer].label} hat nur ${fmtQty(held)} Stück ${asset.name}.` : `Verkauf nicht möglich: ${ACCOUNTS[currentPlayer].label} besitzt keine ${asset.name}.`); return false; }
    const revenue = qty * price;
    p.cash += revenue;
    p.holdings[symbol] = round2(held - qty);
    if (p.holdings[symbol] <= 0) delete p.holdings[symbol];
    addLog(p, `Verkauf: ${fmtQty(qty)} × ${asset.name} zu ${fmtPrice(price)} (${fmtEUR(revenue)})`);
    showMessage(`Verkauft: ${fmtQty(qty)} × ${asset.name} für ${fmtEUR(revenue)}.`, "ok");
  }
  // Stückzahl nach erfolgreichem Trade wieder auf 1 (vor render(), das Eingaben übernimmt)
  const qtyInput = document.getElementById(`qty-${symbol}`);
  if (qtyInput) qtyInput.value = "1";
  saveState();
  render();
  return true;
}

function addLog(p, text) {
  p.log.unshift({ t: Date.now(), text });
  p.log = p.log.slice(0, 100);
}

// ---------- Anzeige ----------

function render() {
  if (!currentPlayer) return; // nicht angemeldet
  const p = player();
  const hv = holdingsValue(p);
  const total = p.cash + hv;
  const pnl = total - START_CAPITAL;

  document.getElementById("cash").textContent = fmtEUR(p.cash);
  document.getElementById("holdings-value").textContent = fmtEUR(hv);
  document.getElementById("total-value").textContent = fmtEUR(total);
  const pnlEl = document.getElementById("pnl");
  pnlEl.textContent = (pnl >= 0 ? "+" : "") + fmtEUR(pnl);
  pnlEl.className = "value " + (pnl >= 0 ? "pos" : "neg");

  document.getElementById("account-name").textContent = ACCOUNTS[currentPlayer].label;

  // Rangliste
  const rows = Object.keys(ACCOUNTS).map(key => {
    const pl = state.players[key];
    const t = totalValue(pl);
    return { key, label: ACCOUNTS[key].label, total: t, pnl: t - START_CAPITAL };
  }).sort((a, b) => b.total - a.total);
  document.querySelector("#leaderboard tbody").innerHTML = rows.map((r, i) =>
    `<tr><td>${i + 1}</td><td>${r.label}${r.key === currentPlayer ? " (du)" : ""}</td><td>${fmtEUR(r.total)}</td><td class="${r.pnl >= 0 ? "pos" : "neg"}">${r.pnl >= 0 ? "+" : ""}${fmtEUR(r.pnl)}</td></tr>`
  ).join("");

  renderWinners();
  renderOverview();
  renderMarket();
  renderPortfolioChart();

  // Trade-Log: eigenes Konto (Standard) oder alle Konten, neueste zuerst
  document.querySelectorAll("#log-filter button").forEach(b => b.classList.toggle("active", b.dataset.log === logView));
  const entries = Object.keys(ACCOUNTS)
    .filter(key => logView === "all" || key === currentPlayer)
    .flatMap(key => state.players[key].log.map(e => ({ ...e, key })))
    .sort((a, b) => b.t - a.t)
    .slice(0, 200);
  document.getElementById("trade-log").innerHTML = entries.map(e => {
    const time = e.t ? new Date(e.t).toLocaleString("de-DE") + " Uhr" : "";
    return `<li><span class="log-player" style="background:${ACCOUNTS[e.key].color}">${ACCOUNTS[e.key].label}</span> <span class="log-time">${time}</span><br>${e.text}</li>`;
  }).join("");
  document.getElementById("log-empty").style.display = entries.length ? "none" : "block";
}

// ---------- Suche / Filter ----------

function normalize(s) {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function filteredAssets() {
  const q = normalize(document.getElementById("asset-search").value.trim());
  const type = document.getElementById("asset-type").value;
  return ASSETS.filter(a =>
    (type === "all" || a.type === type) &&
    (!q || normalize(a.name).includes(q) || normalize(a.symbol).includes(q))
  );
}

function renderMarket() {
  if (!currentPlayer) return; // nicht angemeldet
  const p = player();
  // eingegebene Stückzahlen beim Neuzeichnen behalten
  const qtys = {};
  document.querySelectorAll("#market .qty").forEach(el => { qtys[el.id] = el.value; });
  const list = filteredAssets();
  document.getElementById("market-empty").hidden = list.length > 0;
  document.querySelector("#market tbody").innerHTML = list.map(a => {
    const pr = prices[a.symbol] || { price: a.fallback, live: false };
    const held = p.holdings[a.symbol] || 0;
    return `<tr>
      <td class="c-asset"><button class="asset-link" data-asset="${a.symbol}" title="Kursverlauf anzeigen">${a.name}</button><br><span class="hint">${a.symbol} · ${a.type === "crypto" ? "Krypto" : "Aktie"}</span><br>${priceBadge(a)}</td>
      <td class="c-price">${fmtPrice(pr.price)}</td>
      <td class="c-held" data-label="Bestand">${fmtQty(held)}</td>
      <td class="c-value" data-label="Wert">${fmtEUR(held * pr.price)}</td>
      <td class="c-trade">
        <input type="text" inputmode="decimal" value="${qtys["qty-" + a.symbol] || 1}" class="qty" id="qty-${a.symbol}"
          aria-label="Stückzahl ${a.symbol}" title="${a.type === "crypto" ? "Krypto: Bruchteile in 0,01-Schritten, z. B. 0,05" : "Aktien: nur ganze Stücke"}">
        <button class="buy" data-symbol="${a.symbol}" data-side="buy">Kaufen</button>
        <button class="sell" data-symbol="${a.symbol}" data-side="sell">Verkaufen</button>
      </td>
    </tr>`;
  }).join("");
}

// ---------- Events ----------

// ---------- Sieger: Woche, Monat, Jahr, gesamt ----------

// Beginn des laufenden Kalender-Zeitraums (lokale Zeit, Woche ab Montag)
function periodStart(kind, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (kind === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (kind === "month") d.setDate(1);
  if (kind === "year") d.setMonth(0, 1);
  return d.getTime();
}

// Wert zu Beginn des Zeitraums: letzter Verlaufspunkt davor, sonst 10.000 €
function valueAt(p, t) {
  let v = START_CAPITAL;
  for (const pt of p.history) { if (pt.t <= t) v = pt.v; else break; }
  return v;
}

function hasDataSince(p, t) {
  return p.history.some(pt => pt.t >= t) || p.log.some(e => e.t >= t);
}

// Gewinner eines Zeitraums: größter Gewinn (aktueller Wert − Startwert), nur wenn > 0
function periodWinner(kind) {
  const start = periodStart(kind);
  const rows = Object.keys(ACCOUNTS)
    .filter(id => hasDataSince(state.players[id], start))
    .map(id => ({ id, gain: totalValue(state.players[id]) - valueAt(state.players[id], start) }))
    .sort((a, b) => b.gain - a.gain);
  return rows.length && rows[0].gain > 0.005 ? rows[0] : null;
}

function overallWinner() {
  const rows = Object.keys(ACCOUNTS).map(id => ({ id, gain: totalValue(state.players[id]) - START_CAPITAL }))
    .sort((a, b) => b.gain - a.gain);
  return rows[0].gain > 0.005 ? rows[0] : null;
}

function renderWinners() {
  const now = new Date();
  const weekStart = new Date(periodStart("week"));
  const cats = [
    { title: "Gesamtsieger", sub: "höchster Depotwert", w: overallWinner() },
    { title: "Wochensieger", sub: "seit Mo " + weekStart.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" }), w: periodWinner("week") },
    { title: "Monatssieger", sub: now.toLocaleDateString("de-DE", { month: "long", year: "numeric" }), w: periodWinner("month") },
    { title: "Jahressieger", sub: String(now.getFullYear()), w: periodWinner("year") },
  ];
  document.getElementById("winners").innerHTML = cats.map(c => `<div class="winner">
      <span class="winner-title">🏆 ${c.title}</span>
      <span class="winner-sub">${c.sub}</span>
      ${c.w
        ? `<span class="winner-name" style="color:${ACCOUNTS[c.w.id].color}">${ACCOUNTS[c.w.id].label}</span><span class="pos">+${fmtEUR(c.w.gain)}</span>`
        : `<span class="winner-none">noch kein Gewinner</span>`}
    </div>`).join("");
}

let logView = "own"; // "own" = nur eigenes Konto, "all" = alle Konten
document.getElementById("log-filter").addEventListener("click", e => {
  const btn = e.target.closest("button[data-log]");
  if (!btn) return;
  logView = btn.dataset.log;
  render();
});

// ---------- Login ----------

function normalizeName(s) {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function showLogin(errorText = "") {
  document.getElementById("login-screen").hidden = false;
  document.getElementById("app").hidden = true;
  const err = document.getElementById("login-error");
  err.textContent = errorText;
  err.hidden = !errorText;
}

function showApp() {
  document.getElementById("login-screen").hidden = true;
  document.getElementById("app").hidden = false;
  render();
}

document.getElementById("login-form").addEventListener("submit", async e => {
  e.preventDefault();
  const nameEl = document.getElementById("login-name"), pwEl = document.getElementById("login-password");
  const id = Object.keys(ACCOUNTS).find(k => normalizeName(ACCOUNTS[k].label) === normalizeName(nameEl.value));
  if (!window.crypto || !crypto.subtle) { showLogin("Anmeldung nicht möglich: Der Browser erlaubt die Prüfung nur über HTTPS."); return; }
  const hash = await sha256Hex(pwEl.value);
  if (!id || hash !== ACCOUNTS[id].hash) {
    showLogin("Name oder Passwort falsch. Bitte erneut versuchen.");
    pwEl.value = "";
    pwEl.focus();
    return;
  }
  currentPlayer = id;
  sessionStorage.setItem(SESSION_KEY, id);
  pwEl.value = "";
  showMessage("");
  showApp();
});

document.getElementById("logout-btn").addEventListener("click", () => {
  closePlayerReset();
  currentPlayer = null;
  sessionStorage.removeItem(SESSION_KEY);
  showMessage("");
  document.getElementById("login-name").value = "";
  showLogin();
  document.getElementById("login-name").focus();
});

document.querySelector("#market tbody").addEventListener("click", e => {
  const btn = e.target.closest("button");
  if (!btn) return;
  if (btn.dataset.asset) { selectAsset(btn.dataset.asset); return; }
  if (btn.dataset.side) {
    trade(btn.dataset.symbol, document.getElementById(`qty-${btn.dataset.symbol}`).value, btn.dataset.side);
  }
});
document.getElementById("overview-card").addEventListener("click", e => {
  const btn = e.target.closest("button[data-asset]");
  if (btn) selectAsset(btn.dataset.asset);
});
document.getElementById("asset-search").addEventListener("input", renderMarket);
document.getElementById("asset-type").addEventListener("change", renderMarket);
document.getElementById("asset-ranges").addEventListener("click", e => {
  const btn = e.target.closest("button[data-days]");
  if (!btn) return;
  selectedDays = parseInt(btn.dataset.days, 10);
  renderAssetChart();
});
document.getElementById("asset-close").addEventListener("click", () => selectAsset(null));
let resizeTimer = null;
let lastWidth = window.innerWidth;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (window.innerWidth === lastWidth) return; // z. B. Adressleiste am Handy
    lastWidth = window.innerWidth;
    renderPortfolioChart();
    drawAssetChart();
  }, 150);
});
document.getElementById("refresh-btn").addEventListener("click", refreshPrices);
// Zweistufige Bestätigung direkt in der Seite (statt confirm()):
// 1. Klick zeigt „Wirklich zurücksetzen?“ mit Bestätigen/Abbrechen, 2. Klick führt aus.
function setupConfirm(buttonId, getQuestion, onConfirm) {
  const btn = document.getElementById(buttonId);
  const box = document.createElement("div");
  box.className = "confirm-box";
  box.hidden = true;
  box.innerHTML = `<p class="confirm-text"></p>
    <div class="confirm-actions">
      <button type="button" class="danger strong confirm-yes">Ja, zurücksetzen</button>
      <button type="button" class="confirm-no">Abbrechen</button>
    </div>`;
  btn.after(box);
  const close = () => { box.hidden = true; btn.hidden = false; };
  btn.addEventListener("click", () => {
    box.querySelector(".confirm-text").textContent = getQuestion();
    btn.hidden = true;
    box.hidden = false;
    box.querySelector(".confirm-no").focus();
  });
  box.querySelector(".confirm-no").addEventListener("click", close);
  box.querySelector(".confirm-yes").addEventListener("click", () => { close(); onConfirm(); });
  return close;
}

const closePlayerReset = setupConfirm("reset-btn",
  () => `Wirklich zurücksetzen? Das Depot von ${ACCOUNTS[currentPlayer].label} (Cash, Bestand, Trades, Verlauf) wird auf 10.000 € zurückgesetzt. Die anderen Konten bleiben unverändert.`,
  () => {
    const label = ACCOUNTS[currentPlayer].label;
    state.players[currentPlayer] = defaultPlayer();
    saveState();
    render();
    showMessage(`Depot von ${label} wurde auf 10.000 € zurückgesetzt.`, "ok");
  });

setupConfirm("reset-game-btn",
  () => "Wirklich zurücksetzen? Für ALLE vier Konten werden Guthaben (zurück auf 10.000 €), Portfolios, Trade-Logs und Portfolio-Verläufe gelöscht. Das lässt sich nicht rückgängig machen.",
  () => {
    state = { accounts: true, players: Object.fromEntries(Object.keys(ACCOUNTS).map(k => [k, defaultPlayer()])) };
    saveState();
    render();
    showMessage("Das gesamte Spiel wurde zurückgesetzt – alle vier Konten starten wieder mit 10.000 €.", "ok");
  });


// Start: Fallback-Preise sofort anzeigen, dann Live-Kurse holen
for (const a of ASSETS) prices[a.symbol] = { price: a.fallback, live: false };
applyStockPrices();
saveState();
if (currentPlayer) showApp(); else showLogin();
refreshPrices();
setInterval(refreshPrices, 60 * 1000);
