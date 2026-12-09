// TradingSimulator – Player 1 vs. Player 2
// Fake-Geld (10.000 € Startkapital pro Spieler), echte Kurse wo möglich.
// Krypto: CoinGecko Simple Price API (EUR). Aktien: Stooq CSV (Versuch –
// Stand 09.12.2026 ist Stooq per Browser-Fetch blockiert: q/l/ liefert 404,
// q/d/l/ verlangt eine JS-Bot-Prüfung. Aktien fallen daher fast immer auf
// die Fallback-Preise zurück. Das wird in der Statuszeile angezeigt.
// Fallback-Preise: Stand 09.12.2026 (Krypto live von CoinGecko, Aktien aus
// Finnhub/Bitpanda-Kursen desselben Tages, USD→EUR ca. 0,92).

const START_CAPITAL = 10000;
const STORAGE_KEY = "trading-simulator-v1";
const HISTORY_MIN_GAP_MS = 60 * 1000; // höchstens ein Verlaufspunkt pro Minute
const HISTORY_MAX_POINTS = 600;        // danach werden ältere Punkte ausgedünnt

const ASSETS = [
  { symbol: "AAPL",   name: "Apple",    type: "stock",  stooq: "aapl.us", fallback: 325 },
  { symbol: "TSLA",   name: "Tesla",    type: "stock",  stooq: "tsla.us", fallback: 335 },
  { symbol: "NVDA",   name: "Nvidia",   type: "stock",  stooq: "nvda.us", fallback: 120 },
  { symbol: "DTE.DE", name: "Telekom",  type: "stock",  stooq: "dte.de",  fallback: 26 },
  { symbol: "SAP.DE", name: "SAP",      type: "stock",  stooq: "sap.de",  fallback: 191 },
  { symbol: "BTC",    name: "Bitcoin",  type: "crypto", coingecko: "bitcoin",  fallback: 44678 },
  { symbol: "ETH",    name: "Ethereum", type: "crypto", coingecko: "ethereum", fallback: 1328 },
  { symbol: "SOL",    name: "Solana",   type: "crypto", coingecko: "solana",   fallback: 56 },
];

const PLAYERS = {
  p1: { label: "Player 1" },
  p2: { label: "Player 2" },
};

let prices = {};          // symbol -> { price, live: bool }
let state = loadState();
let currentPlayer = state.current || "p1";

function defaultPlayer() {
  return { cash: START_CAPITAL, holdings: {}, log: [], history: [{ t: Date.now(), v: START_CAPITAL }] };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.players && parsed.players.p1 && parsed.players.p2) return parsed;
      // Älterer Stand mit anderen Spieler-Schlüsseln: Reihenfolge übernehmen
      // (erster Spieler -> Player 1, zweiter -> Player 2).
      const old = parsed.players ? Object.values(parsed.players) : [];
      if (old.length === 2) {
        const keys = Object.keys(parsed.players);
        const current = keys.indexOf(parsed.current) === 1 ? "p2" : "p1";
        return { current, players: { p1: old[0], p2: old[1] } };
      }
    }
  } catch (e) { /* kaputter Stand -> neu anfangen */ }
  return { current: "p1", players: { p1: defaultPlayer(), p2: defaultPlayer() } };
}

// Ältere Stände ohne Verlauf ergänzen
for (const p of Object.values(state.players)) {
  if (!Array.isArray(p.history)) p.history = [];
}

function saveState() {
  state.current = currentPlayer;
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
  const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=eur`);
  if (!res.ok) throw new Error("CoinGecko HTTP " + res.status);
  const data = await res.json();
  for (const a of ASSETS.filter(x => x.type === "crypto")) {
    if (data[a.coingecko] && data[a.coingecko].eur) {
      prices[a.symbol] = { price: data[a.coingecko].eur, live: true };
    }
  }
}

async function fetchStocks() {
  // USD/EUR-Kurs für die US-Aktien (Stooq liefert US-Kurse in USD, DE-Kurse in EUR)
  let eurPerUsd = 0.92;
  try {
    const fx = await fetch("https://api.frankfurter.app/latest?from=USD&to=EUR");
    const fxData = await fx.json();
    if (fxData.rates && fxData.rates.EUR) eurPerUsd = fxData.rates.EUR;
  } catch (e) { /* Fallback-Kurs 0,86 bleibt */ }

  const symbols = ASSETS.filter(a => a.type === "stock").map(a => a.stooq).join(",");
  const res = await fetch(`https://stooq.com/q/l/?s=${symbols}&f=sd2t2ohlcv&h&e=csv`);
  if (!res.ok) throw new Error("Stooq HTTP " + res.status);
  const text = await res.text();
  const lines = text.trim().split("\n").slice(1); // Kopfzeile weg
  for (const line of lines) {
    const cols = line.split(",");
    const sym = (cols[0] || "").toUpperCase(); // z.B. AAPL.US
    const close = parseFloat(cols[6]);
    if (!sym || isNaN(close)) continue;
    const asset = ASSETS.find(a => a.stooq.toUpperCase() === sym);
    if (!asset) continue;
    const priceEUR = asset.stooq.endsWith(".us") ? close * eurPerUsd : close;
    prices[asset.symbol] = { price: priceEUR, live: true };
  }
}

async function refreshPrices() {
  const statusEl = document.getElementById("price-status");
  let liveCrypto = false, liveStocks = false;
  try { await fetchCrypto(); liveCrypto = true; } catch (e) { console.warn("Krypto-Kurse fehlgeschlagen:", e); }
  try { await fetchStocks(); liveStocks = true; } catch (e) { console.warn("Aktien-Kurse fehlgeschlagen:", e); }

  // Fallback für alles, was nicht live kam
  for (const a of ASSETS) {
    if (!prices[a.symbol]) prices[a.symbol] = { price: a.fallback, live: false };
  }

  const liveCount = Object.values(prices).filter(p => p.live).length;
  const now = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  if (liveCount === ASSETS.length) {
    statusEl.textContent = `Alle Kurse live (Stand ${now} Uhr).`;
  } else if (liveCount === 0) {
    statusEl.textContent = `Keine Live-Kurse erreichbar (Stand ${now} Uhr) – es werden Fallback-Preise gezeigt.`;
  } else {
    const missing = ASSETS.filter(a => !prices[a.symbol].live).map(a => a.symbol).join(", ");
    statusEl.textContent = `Teilweise live (Stand ${now} Uhr). Fallback-Preise bei: ${missing}.`;
  }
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

const CHART_COLORS = { p1: "#60a5fa", p2: "#f59e0b", asset: "#4ade80" };

function fmtAxisTime(t, spanMs) {
  const d = new Date(t);
  if (spanMs < 36 * 3600 * 1000) return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}

// series: [{ label, color, width, points: [{ t, v }] }], opts: { baseline, valueFmt }
function lineChart(series, opts = {}) {
  const W = 640, H = 240, padL = 70, padR = 12, padT = 12, padB = 28;
  const all = series.flatMap(s => s.points);
  if (all.length < 2) return `<p class="hint">Noch zu wenige Datenpunkte für einen Chart.</p>`;
  const fmt = opts.valueFmt || fmtEUR;
  let tMin = Math.min(...all.map(p => p.t)), tMax = Math.max(...all.map(p => p.t));
  let vMin = Math.min(...all.map(p => p.v)), vMax = Math.max(...all.map(p => p.v));
  if (opts.baseline != null) { vMin = Math.min(vMin, opts.baseline); vMax = Math.max(vMax, opts.baseline); }
  if (vMax === vMin) { vMax += Math.abs(vMax) * 0.01 || 1; vMin -= Math.abs(vMin) * 0.01 || 1; }
  if (tMax === tMin) tMax = tMin + 1;
  const pad = (vMax - vMin) * 0.08; vMin -= pad; vMax += pad;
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
  const series = Object.keys(PLAYERS).map(key => ({
    label: PLAYERS[key].label + (key === currentPlayer ? " (du)" : ""),
    color: CHART_COLORS[key],
    width: key === currentPlayer ? 3 : 1.5,
    points: state.players[key].history,
  }));
  document.getElementById("portfolio-chart").innerHTML =
    lineChart(series, { baseline: START_CAPITAL, ariaLabel: "Portfolio-Verlauf beider Spieler" });
}

// ---------- Handeln ----------

function trade(symbol, qty, side) {
  const p = player();
  const price = prices[symbol].price;
  qty = Math.floor(qty);
  if (!qty || qty <= 0) { alert("Bitte eine Stückzahl über 0 eingeben."); return; }
  const asset = ASSETS.find(a => a.symbol === symbol);

  if (side === "buy") {
    const cost = qty * price;
    if (cost > p.cash) { alert(`Nicht genug Cash. ${qty} × ${asset.name} kosten ${fmtEUR(cost)}, du hast ${fmtEUR(p.cash)}.`); return; }
    p.cash -= cost;
    p.holdings[symbol] = (p.holdings[symbol] || 0) + qty;
    addLog(p, `Kauf: ${qty} × ${asset.name} zu ${fmtPrice(price)} (${fmtEUR(cost)})`);
  } else {
    const held = p.holdings[symbol] || 0;
    if (qty > held) { alert(`Du hast nur ${held} Stück ${asset.name}.`); return; }
    const revenue = qty * price;
    p.cash += revenue;
    p.holdings[symbol] = held - qty;
    if (p.holdings[symbol] === 0) delete p.holdings[symbol];
    addLog(p, `Verkauf: ${qty} × ${asset.name} zu ${fmtPrice(price)} (${fmtEUR(revenue)})`);
  }
  saveState();
  render();
}

function addLog(p, text) {
  const time = new Date().toLocaleString("de-DE");
  p.log.unshift(`${time} Uhr – ${text}`);
  p.log = p.log.slice(0, 100);
}

// ---------- Anzeige ----------

function render() {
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

  document.getElementById("btn-p1").classList.toggle("active", currentPlayer === "p1");
  document.getElementById("btn-p2").classList.toggle("active", currentPlayer === "p2");

  // Rangliste
  const rows = Object.keys(PLAYERS).map(key => {
    const pl = state.players[key];
    const t = totalValue(pl);
    return { key, label: PLAYERS[key].label, total: t, pnl: t - START_CAPITAL };
  }).sort((a, b) => b.total - a.total);
  document.querySelector("#leaderboard tbody").innerHTML = rows.map((r, i) =>
    `<tr><td>${i + 1}</td><td>${r.label}${r.key === currentPlayer ? " (du)" : ""}</td><td>${fmtEUR(r.total)}</td><td class="${r.pnl >= 0 ? "pos" : "neg"}">${r.pnl >= 0 ? "+" : ""}${fmtEUR(r.pnl)}</td></tr>`
  ).join("");

  // Markt
  document.querySelector("#market tbody").innerHTML = ASSETS.map(a => {
    const pr = prices[a.symbol] || { price: a.fallback, live: false };
    const held = p.holdings[a.symbol] || 0;
    return `<tr>
      <td><strong>${a.name}</strong><br><span class="hint">${a.symbol} · ${a.type === "crypto" ? "Krypto" : "Aktie"}${pr.live ? "" : " · Fallback"}</span></td>
      <td>${fmtPrice(pr.price)}</td>
      <td>${held}</td>
      <td>${fmtEUR(held * pr.price)}</td>
      <td>
        <input type="number" min="1" value="1" class="qty" id="qty-${a.symbol}" aria-label="Stückzahl ${a.symbol}">
        <button class="buy" data-symbol="${a.symbol}" data-side="buy">Kaufen</button>
        <button class="sell" data-symbol="${a.symbol}" data-side="sell">Verkaufen</button>
      </td>
    </tr>`;
  }).join("");

  document.querySelectorAll("#market button.buy, #market button.sell").forEach(btn => {
    btn.addEventListener("click", () => {
      const qty = parseInt(document.getElementById(`qty-${btn.dataset.symbol}`).value, 10);
      trade(btn.dataset.symbol, qty, btn.dataset.side);
    });
  });

  renderPortfolioChart();

  // Trade-Log
  const logEl = document.getElementById("trade-log");
  logEl.innerHTML = p.log.map(entry => `<li>${entry}</li>`).join("");
  document.getElementById("log-empty").style.display = p.log.length ? "none" : "block";
}

// ---------- Events ----------

document.getElementById("btn-p1").addEventListener("click", () => { currentPlayer = "p1"; saveState(); render(); });
document.getElementById("btn-p2").addEventListener("click", () => { currentPlayer = "p2"; saveState(); render(); });
document.getElementById("refresh-btn").addEventListener("click", refreshPrices);
document.getElementById("reset-btn").addEventListener("click", () => {
  if (!confirm(`Depot von ${PLAYERS[currentPlayer].label} wirklich zurücksetzen? Cash und Bestand gehen verloren.`)) return;
  state.players[currentPlayer] = defaultPlayer();
  saveState();
  render();
});

// Start: Fallback-Preise sofort anzeigen, dann Live-Kurse holen
for (const a of ASSETS) prices[a.symbol] = { price: a.fallback, live: false };
saveState();
render();
refreshPrices();
setInterval(refreshPrices, 60 * 1000);
