"use strict";

const APP_VERSION = "2.8.0";        // à garder identique à VERSION dans sw.js
const SUPABASE = {
  url: "https://gwsomltfixhoikwkpqmd.supabase.co",
  key: "sb_publishable_ZtC6h8l38XYDa8WXo1-Zmw_tIrTIhmh",   // clé publique, lecture seule
};
const ORDER = ["agents", "bold", "benchmark", "livret_a", "random", "random_large", "agents_lowcost"];
const SHORT = { agents: "Équipe", bold: "Audacieuse", agents_lowcost: "Équipe low-cost", benchmark: "ETF Monde", random: "Aléatoire", random_large: "Aléatoire large", livret_a: "Livret A" };
const state = {};

// --- Utilitaires -------------------------------------------------------------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = (x, d = 2) => x == null ? "–" : Number(x).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d }) + " €";
const pct = (x, sign = true) => x == null ? "–" : (sign && x > 0 ? "+" : "") + Number(x).toLocaleString("fr-FR", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + " %";
const cls = (x) => (x > 0 ? "pos" : x < 0 ? "neg" : "");
const fmtDate = (d) => new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
// Performance en % : pondérée par le temps (indépendante des versements) ; repli sur l'ancien calcul sans « twr ».
const ret = (b) => { const s = b.series; return s.length ? (s.at(-1).twr ?? (s.at(-1).total / b.deposits - 1) * 100) : 0; };
const last = (b) => (b.series.length ? b.series[b.series.length - 1].total : b.deposits);

// Données : table pea_docs de Supabase (une ligne par fichier JSON exporté par le run quotidien).
// Copie locale en secours hors connexion.
class NotFound extends Error {}

const cacheGet = (k) => { try { return JSON.parse(localStorage.getItem("pea:" + k)); } catch { return null; } };
const cacheSet = (k, v) => { try { localStorage.setItem("pea:" + k, JSON.stringify(v)); } catch {} };

// Mode démo, en local uniquement (http://localhost:…/?demo) : lit les fichiers JSON de docs/data/
const DEMO = location.hostname === "localhost" && new URLSearchParams(location.search).has("demo");

async function getJSON(path) {
  if (DEMO) {
    const r = await fetch(`data/${path}?t=${Date.now()}`);
    if (!r.ok) throw new NotFound(path);
    noteSync(new Date().toISOString(), false);
    return r.json();
  }
  try {
    const r = await fetch(`${SUPABASE.url}/rest/v1/pea_docs?select=data,updated_at&key=eq.${encodeURIComponent(path)}`,
      { headers: { apikey: SUPABASE.key }, cache: "no-store" });
    if (!r.ok) throw new Error(`Supabase ${r.status}`);
    const rows = await r.json();
    if (!rows.length) throw new NotFound(path);
    cacheSet(path, rows[0]);
    noteSync(rows[0].updated_at, false);
    return rows[0].data;
  } catch (e) {
    if (e instanceof NotFound) throw e;
    const cached = cacheGet(path);
    if (!cached) throw e;
    noteSync(cached.updated_at, true);
    return cached.data;
  }
}

function noteSync(updatedAt, offline) {
  if (!state.syncedAt || updatedAt > state.syncedAt) state.syncedAt = updatedAt;
  state.offline = state.offline || offline;
}

// --- Chargement --------------------------------------------------------------
async function load() {
  const btn = $("#refresh");
  btn.classList.add("spin");
  state.syncedAt = null; state.offline = false;
  try {
    const [summary, orders, index, pms] = await Promise.all([
      getJSON("summary.json"), getJSON("orders.json"), getJSON("journal/index.json"), getJSON("postmortems.json"),
    ]);
    Object.assign(state, { summary, orders, index, pms, loadedAt: new Date() });
    state.report = await getJSON("report.json").catch(() => null);
    state.knowledge = await getJSON("knowledge.json").catch(() => null);
    state.agents = await getJSON("agents.json").catch(() => null);
    state.usage = await getJSON("usage.json").catch(() => null);
    state.settings = await fetchSettings();
    state.profiles = await getJSON("profiles.json").catch(() => null);
    render();
  } catch (e) {
    $("#subtitle").textContent = "Données indisponibles (" + e.message + ")";
  } finally {
    btn.classList.remove("spin");
    state.status = await getJSON("status.json").catch(() => null);
    renderAlert();
    renderFooter();
  }
}

// Bandeau rouge si le dernier run a eu un problème (indépendant de l'alerte par mail)
function renderAlert() {
  const s = state.status, el = $("#alert");
  const notices = s?.notices || [];
  if (!s || (s.ok && !notices.length)) { el.hidden = true; return; }
  if (s.ok) {                                   // simple rappel (ex. taux du Livret A à mettre à jour), pas une panne
    el.className = "alert-bar notice";
    el.innerHTML = `<b>ℹ️ À faire</b>${notices.map((w) => `<div class="small">${esc(w)}</div>`).join("")}`;
    el.hidden = false;
    return;
  }
  el.className = "alert-bar";
  const t = new Date(s.run_at).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const items = s.error ? [s.error] : s.warnings;
  el.innerHTML = `<b>⚠️ Dernier run (${esc(t)}) : ${s.error ? "échec" : "problème"}</b>${items.map((w) => `<div class="small">${esc(w)}</div>`).join("")}`;
  el.hidden = false;
}

function renderFooter() {
  const t = (d) => new Date(d).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const parts = [`PEA sim v${APP_VERSION}`];
  if (state.syncedAt) parts.push(`données du ${t(state.syncedAt)}`);
  if (state.loadedAt) parts.push(`vérifié à ${state.loadedAt.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`);
  $("#footer").innerHTML = esc(parts.join(" · ")) + (state.offline ? ` · <span class="neg">hors ligne (copie locale)</span>` : "");
}

function render() {
  const s = state.summary, h = s.horizon;
  $("#subtitle").textContent = h
    ? `Séance ${h.session_no}/${s.total_sessions} · au ${fmtDate(s.as_of)} · bilan le ${fmtDate(h.end)}`
    : "La simulation n'a pas encore démarré";
  renderHero(); renderKpis(); renderChart(); renderDaily(); renderPositions(); renderOrders(); renderJournal(); renderAgents(); renderLearning(); renderLessons(); renderReport();
}

// Valeur actuelle du portefeuille de l'équipe, en grand en haut de page
function renderHero() {
  const s = state.summary, a = s.books.agents, capital = a.deposits || s.capital || 1000;
  const pts = a.series;
  if (!pts.length) {
    $("#hero").innerHTML = `<div class="hero-label">Mon argent aujourd'hui</div>
      <div class="hero-value">${eur(capital)}</div>
      <div class="hero-sub muted">Capital de départ · la simulation démarre au premier run de 18h</div>`;
    return;
  }
  const lastPt = pts.at(-1), now = lastPt.total, prev = pts.length > 1 ? pts.at(-2).total : now;
  const gain = now - capital, day = now - prev - (pts.length > 1 ? lastPt.flow || 0 : 0);   // sans le versement du jour
  const invested = now - a.cash;
  const signed = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + eur(Math.abs(x));
  const topups = (a.deposit_events || []).length > 1;
  $("#hero").innerHTML = `<div class="hero-label">Mon argent au ${fmtDate(lastPt.date)}</div>
    <div class="hero-value">${eur(now)}</div>
    <div class="hero-gain ${cls(gain)}">${signed(gain)} (${pct(ret(a))}) depuis le départ</div>
    ${topups ? `<div class="hero-sub muted small">Versé : ${eur(capital)} au total · la performance en % ne compte pas les versements</div>` : ""}
    <div class="hero-row">
      <span>Aujourd'hui <b class="${cls(day)}">${signed(day)} (${pct(day / prev * 100)})</b></span>
      <span>Cash <b>${eur(a.cash)}</b></span>
      <span>Investi <b>${eur(invested)}</b></span>
    </div>`;
}

// Valeur à chaque clôture, la plus récente en premier
function renderDaily() {
  const a = state.summary.books.agents, capital = a.deposits || state.summary.capital || 1000;
  const pts = a.series;
  if (!pts.length) { $("#daily").innerHTML = `<h2>Jour par jour</h2><p class="empty">Première valeur ce soir après le run.</p>`; return; }
  const rows = pts.map((p, i) => {
    const prev = i ? pts[i - 1].total : p.total, d = i ? p.total - prev - (p.flow || 0) : 0;   // hors versement du jour
    const dep = i && p.flow ? `<div class="muted small">+ ${eur(p.flow, 0)} versés</div>` : "";
    return `<tr><td class="nowrap">${fmtDate(p.date)}${dep}</td><td class="num"><b>${eur(p.total)}</b></td>
      <td class="num ${cls(d)}">${d > 0 ? "+" : ""}${eur(d)}</td><td class="num ${cls(d)}">${pct(prev ? d / prev * 100 : 0)}</td>
      <td class="num ${cls(p.twr ?? p.total - capital)}">${pct(p.twr ?? (p.total / capital - 1) * 100)}</td></tr>`;
  }).reverse();
  const head = `<tr><th>Clôture</th><th class="num">Valeur</th><th class="num">Jour</th><th class="num">Jour %</th><th class="num">Total %</th></tr>`;
  const table = (r) => `<div class="table-wrap"><table>${head}${r.join("")}</table></div>`;
  $("#daily").innerHTML = `<div class="card-head"><h2>Jour par jour</h2><span class="muted small">versé ${eur(capital, 0)}</span></div>
    ${table(rows.slice(0, 7))}${rows.length > 7 ? `<details><summary>Voir les ${rows.length - 7} jours précédents</summary>${table(rows.slice(7))}</details>` : ""}`;
}

function renderKpis() {
  const s = state.summary, b = s.books, a = b.agents, h = s.horizon;
  const gap = (k) => ret(a) - ret(b[k]);
  const cards = [
    ["Séance", h ? `${h.session_no} / ${s.total_sessions}` : "–", h ? `bilan du mois ${h.month} le ${fmtDate(h.end)}` : "départ ce soir"],
    ["vs ETF Monde", `<span class="${cls(gap("benchmark"))}">${pct(gap("benchmark"))}</span>`, `ETF ${pct(ret(b.benchmark))}`],
    ["vs Aléatoire", `<span class="${cls(gap("random"))}">${pct(gap("random"))}</span>`,
      `4 titres ${pct(ret(b.random))}` + (b.random_large ? ` · 20 titres ${pct(ret(b.random_large))}` : "")],
    ...(b.livret_a ? [["vs Livret A", `<span class="${cls(gap("livret_a"))}">${pct(gap("livret_a"))}</span>`, `${esc(b.livret_a.label)} ${pct(ret(b.livret_a))}`]] : []),
    ["Frais payés", eur(a.fees), `low-cost : ${eur(b.agents_lowcost.fees)}`],
    ...(boldSince() ? [(() => { const x = boldSince(); return ["Audacieuse vs prudente",
      `<span class="${cls(x.gap)}">${pct(x.gap)}</span>`, `depuis le ${fmtDate(x.start)} : ${pct(x.bold)} vs ${pct(x.prudent)}`]; })()] : []),
  ];
  $("#kpis").innerHTML = cards.map(([l, v, s]) =>
    `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="sub muted">${s}</div></div>`).join("");
}

// --- Graphique (SVG maison, sans dépendance) ---------------------------------
// Performance de l'équipe audacieuse et de l'équipe prudente depuis le départ de l'audacieuse
function boldSince() {
  const b = state.summary.books, bold = b.bold, a = b.agents;
  if (!bold?.series.length) return null;
  const start = bold.series[0].date, a0 = a.series.filter((p) => p.date <= start).at(-1)?.twr ?? 0;
  const prudent = ((1 + ret(a) / 100) / (1 + a0 / 100) - 1) * 100, boldRet = ret(bold);
  return { start, a0, prudent, bold: boldRet, gap: boldRet - prudent };
}

// Courbes affichées : choix mémorisé ; par défaut, les principales (les autres se rallument dans la légende)
const HIDDEN_DEFAULT = ["agents_lowcost", "random", "random_large"];
function hiddenSet() {
  try { const v = JSON.parse(localStorage.getItem("pea:hidden")); if (Array.isArray(v)) return new Set(v); } catch {}
  return new Set(HIDDEN_DEFAULT);
}
function toggleSeries(k) {
  const h = hiddenSet();
  h.has(k) ? h.delete(k) : h.add(k);
  try { localStorage.setItem("pea:hidden", JSON.stringify([...h])); } catch {}
  renderChart();
}

function renderChart() {
  const books = state.summary.books, hidden = hiddenSet(), since = boldSince();
  const all = ORDER.filter((k) => books[k]?.series.length).map((k) => ({
    key: k, pts: books[k].series.map((p) => {
      const v = p.twr ?? (p.total / books[k].deposits - 1) * 100;
      // l'audacieuse part plus tard : sa courbe démarre au niveau de l'équipe ce jour-là, pour comparer les pentes
      return { d: p.date, v: k === "bold" && since ? ((1 + since.a0 / 100) * (1 + v / 100) - 1) * 100 : v };
    }),
  }));
  const series = all.filter((s) => !hidden.has(s.key));
  const dates = [...new Set(series.flatMap((s) => s.pts.map((p) => p.d)))].sort();
  if (dates.length < 2) { $("#chart").innerHTML = `<p class="empty">Le graphique apparaîtra après la 2ᵉ séance.</p>`; $("#legend").innerHTML = ""; return; }

  const W = Math.max(280, $("#chart").clientWidth), H = 220, L = 38, R = 8, T = 10, B = 22;
  const vals = series.flatMap((s) => s.pts.map((p) => p.v)).concat(0);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max((hi - lo) * 0.12, 0.5); lo -= pad; hi += pad;
  const x = (d) => L + (dates.indexOf(d) / (dates.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const step = niceStep((hi - lo) / 4);
  let grid = "";
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${css("--line")}" ${Math.abs(v) < 1e-9 ? 'stroke-width="1.5"' : ""}/>`;
    grid += `<text x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${v.toFixed(step < 1 ? 1 : 0)}%</text>`;
  }
  const ticks = [...new Set([dates[0], dates[Math.floor(dates.length / 2)], dates[dates.length - 1]])];
  const anchor = (d) => (d === dates[0] ? "start" : d === dates[dates.length - 1] ? "end" : "middle");
  grid += ticks.map((d) => `<text x="${x(d)}" y="${H - 6}" text-anchor="${anchor(d)}">${fmtDate(d)}</text>`).join("");
  const lines = series.slice().reverse().map((s) => {
    const path = s.pts.map((p, i) => `${i ? "L" : "M"}${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
    return `<path d="${path}" fill="none" stroke="${css("--s-" + s.key)}" stroke-width="${s.key === "agents" ? 2.6 : 1.6}" stroke-linejoin="round" stroke-linecap="round"/>`;
  }).join("");
  $("#chart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Performance des portefeuilles">${grid}${lines}</svg>`;
  $("#legend").innerHTML = all.map((s) => {
    const v = s.key === "bold" && since ? since.bold : s.pts.at(-1).v;
    return `<button class="lg ${hidden.has(s.key) ? "off" : ""}" data-k="${s.key}" style="--c:${css("--s-" + s.key)}" aria-pressed="${!hidden.has(s.key)}">
      ${SHORT[s.key]} <b class="${cls(v)}">${pct(v)}</b>${s.key === "bold" && since ? ` <span class="muted">depuis le ${fmtDate(since.start)}</span>` : ""}</button>`;
  }).join("") + `<span class="muted small lg-hint">touche un nom pour l'afficher ou le masquer</span>`;
  document.querySelectorAll("#legend .lg").forEach((b) => b.addEventListener("click", () => toggleSeries(b.dataset.k)));
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}

// --- Onglets -----------------------------------------------------------------
function renderPositions() {
  const s = state.summary, a = s.books.agents;
  let html = `<div class="card"><div class="card-head"><h2>Positions de l'équipe prudente</h2><span class="muted small">cash ${eur(a.cash)}</span></div>`;
  html += s.positions.length ? `<div class="table-wrap"><table>
    <tr><th>Titre</th><th class="num">Qté</th><th class="num">PRU</th><th class="num">Cours</th><th class="num">Poids</th><th class="num">Latent</th></tr>
    ${s.positions.map((p) => `<tr${prof(p.ticker) ? ' class="has-sub"' : ""}><td>${tkLink(p.ticker)}${prof(p.ticker) ? "" : `<div class="muted small">${esc(p.name)}</div>`}</td>
      <td class="num">${p.qty}</td><td class="num">${eur(p.pru)}</td><td class="num">${eur(p.price)}</td>
      <td class="num">${pct(p.weight, false)}</td><td class="num ${cls(p.pnl_pct)}">${pct(p.pnl_pct)}</td></tr>
      ${prof(p.ticker) ? `<tr class="sub"><td colspan="6">${who(p.ticker)}</td></tr>` : ""}`).join("")}
  </table></div>` : `<p class="empty">Aucune position, 100 % cash.</p>`;
  html += `<p class="muted small">P&L réalisé ${eur(a.realized)} · dividendes ${eur(a.dividends)} · frais ${eur(a.fees)}</p></div>`;

  const p = s.pending;
  html += `<div class="card"><div class="card-head"><h2>Ordres pour la prochaine ouverture</h2>${p ? `<span class="muted small">${fmtDate(p.exec_date)}</span>` : ""}</div>`;
  html += p?.orders?.length ? p.orders.map((o) => `<div class="item"><div class="item-head"><div>${sideChip(o.side)} <b>${o.qty}</b> ${tkLink(o.ticker)}</div>
      <span class="muted small">≈ ${eur(o.est_price, 4)}</span></div>${who(o.ticker)}
      <details><summary>Thèse et plan de sortie</summary><p>${esc(o.thesis)}</p><p class="muted">Sortie : ${esc(o.exit_plan)}</p>
      ${o.risk_note ? `<p class="muted">Risque : ${esc(o.risk_note)}</p>` : ""}</details></div>`).join("")
    : `<p class="empty">Aucun ordre en attente.</p>`;
  html += `</div>`;

  html += boldCard();
  html += `<div class="card"><h2>Les autres portefeuilles</h2><div class="table-wrap"><table>
    <tr><th>Livre</th><th class="num">Valeur</th><th class="num">Perf.</th><th class="num">Frais</th><th>Titres</th></tr>
    ${ORDER.map((k) => { const b = s.books[k]; return `<tr><td>${esc(b.label)}</td><td class="num">${eur(last(b))}</td>
      <td class="num ${cls(ret(b))}">${pct(ret(b))}</td><td class="num">${eur(b.fees)}</td><td class="small">${b.positions.length ? b.positions.map(tkLink).join(", ") : "–"}</td></tr>`; }).join("")}
  </table></div></div>`;
  $("#tab-positions").innerHTML = html;
}

function positionsTable(list) {
  return list.length ? `<div class="table-wrap"><table>
    <tr><th>Titre</th><th class="num">Qté</th><th class="num">PRU</th><th class="num">Cours</th><th class="num">Poids</th><th class="num">Latent</th></tr>
    ${list.map((p) => `<tr${prof(p.ticker) ? ' class="has-sub"' : ""}><td>${tkLink(p.ticker)}${prof(p.ticker) ? "" : `<div class="muted small">${esc(p.name)}</div>`}</td>
      <td class="num">${p.qty}</td><td class="num">${eur(p.pru)}</td><td class="num">${eur(p.price)}</td>
      <td class="num">${pct(p.weight, false)}</td><td class="num ${cls(p.pnl_pct)}">${pct(p.pnl_pct)}</td></tr>
      ${prof(p.ticker) ? `<tr class="sub"><td colspan="6">${who(p.ticker)}</td></tr>` : ""}`).join("")}
  </table></div>` : `<p class="empty">Aucune position, 100 % cash.</p>`;
}

const orderItem = (o) => `<div class="item"><div class="item-head"><div>${sideChip(o.side)} <b>${o.qty}</b> ${tkLink(o.ticker)}</div>
  ${o.est_price ? `<span class="muted small">≈ ${eur(o.est_price, 4)}</span>` : ""}</div>${who(o.ticker)}
  <details><summary>Thèse et plan de sortie</summary><p>${esc(o.thesis)}</p><p class="muted">Sortie : ${esc(o.exit_plan)}</p>
  ${o.risk_note ? `<p class="muted">Risque : ${esc(o.risk_note)}</p>` : ""}</details></div>`;

// Équipe audacieuse : même argent au départ, mêmes analystes, chef qui ose des paris concentrés sur des actions
function boldCard() {
  const s = state.summary, bb = s.bold, b = s.books.bold, x = boldSince();
  if (!bb || !b) return "";
  const p = bb.pending, l = bb.last;
  return `<div class="card bold"><div class="card-head"><h2>Équipe audacieuse</h2><span class="muted small">cash ${eur(b.cash)}</span></div>
    <p class="small"><b>${eur(last(b))}</b> · <span class="${cls(x?.bold)}">${pct(x?.bold)}</span> depuis le ${fmtDate(bb.start)}
      <span class="muted">(équipe prudente sur la même période : ${pct(x?.prudent)})</span></p>
    <p class="small muted">Même argent au départ, mêmes analystes et mêmes règles, mais un chef qui ose des paris concentrés sur des actions
      (thèse sourcée, sortie prévue). But : voir si l'audace réfléchie rapporte plus.</p>
    ${positionsTable(bb.positions)}
    <h3>Ordres pour la prochaine ouverture${p ? ` · ${fmtDate(p.exec_date)}` : ""}</h3>
    ${p?.orders?.length ? p.orders.map(orderItem).join("") : `<p class="empty">Aucun ordre en attente.</p>`}
    ${l ? `<details><summary>Sa dernière décision (${fmtDate(l.date)})</summary>${l.view ? `<p class="small">${esc(l.view)}</p>` : ""}
      ${l.no_trade && !l.orders.length ? `<p class="small muted">Pas d'ordre : ${esc(l.no_trade)}</p>` : ""}
      ${l.refused.length ? `<p class="small"><b>Refusés :</b> ${l.refused.map((o) => `${esc(o.side)} ${esc(o.ticker)} (${esc(o.by)} : ${esc(o.reason)})`).join(" ; ")}</p>` : ""}</details>` : ""}
    <p class="muted small">frais ${eur(b.fees)} · P&L réalisé ${eur(b.realized)}</p></div>`;
}

const sideChip = (side) => `<span class="chip ${side === "BUY" ? "buy" : "sell"}">${side === "BUY" ? "Achat" : "Vente"}</span>`;

function renderOrders() {
  const { fills, rejections } = state.orders;
  let html = `<div class="card"><h2>Exécutions de l'équipe</h2>`;
  html += fills.length ? fills.slice().reverse().map((f) => `<div class="item"><div class="item-head">
      <div>${sideChip(f.side)} <b>${f.qty}</b> ${tkLink(f.ticker)} à ${eur(f.price, 4)}</div><span class="muted small">${fmtDate(f.date)}</span></div>
      ${who(f.ticker)}<div class="muted small">montant ${eur(f.amount)} · frais ${eur(f.fees)} · ouverture ${eur(f.ref_price, 4)}</div>
      ${f.thesis ? `<details><summary>Thèse</summary><p>${esc(f.thesis)}</p><p class="muted">Sortie : ${esc(f.exit_plan)}</p></details>` : ""}
    </div>`).join("") : `<p class="empty">Aucune exécution pour l'instant.</p>`;
  html += `</div><div class="card"><h2>Ordres refusés ou bloqués</h2>`;
  const stage = { decision: "contrôle (décision)", execution: "contrôle (exécution)", risk: "gestionnaire de risque" };
  html += rejections.length ? rejections.slice().reverse().map((r) => `<div class="item"><div class="item-head">
      <div>${sideChip(r.side)} <b>${r.qty ?? ""}</b> ${tkLink(r.ticker)}</div><span class="muted small">${fmtDate(r.date)}</span></div>${who(r.ticker)}
      <div class="small"><span class="chip warn">${stage[r.stage] || r.stage}</span>${esc(r.reason)}</div></div>`).join("")
    : `<p class="empty">Aucun refus.</p>`;
  const bf = state.orders.bold_fills || [], br = state.orders.bold_rejections || [];
  if (state.summary.bold) {
    html += `</div><div class="card bold"><h2>Exécutions de l'équipe audacieuse</h2>`;
    html += bf.length ? bf.slice().reverse().map((f) => `<div class="item"><div class="item-head">
        <div>${sideChip(f.side)} <b>${f.qty}</b> ${tkLink(f.ticker)} à ${eur(f.price, 4)}</div><span class="muted small">${fmtDate(f.date)}</span></div>
        ${who(f.ticker)}<div class="muted small">montant ${eur(f.amount)} · frais ${eur(f.fees)}</div>
        ${f.thesis ? `<details><summary>Thèse</summary><p>${esc(f.thesis)}</p><p class="muted">Sortie : ${esc(f.exit_plan)}</p></details>` : ""}
      </div>`).join("") : `<p class="empty">Aucune exécution pour l'instant.</p>`;
    if (br.length) html += `<h3>Refusés ou bloqués</h3>${br.slice().reverse().map((r) => `<p class="small">${sideChip(r.side)} ${tkLink(r.ticker)} · ${fmtDate(r.date)} — ${esc(r.reason)}</p>`).join("")}`;
  }
  $("#tab-orders").innerHTML = html + `</div>`;
}

function renderJournal() {
  const items = state.index;
  $("#tab-journal").innerHTML = `<div class="card"><h2>Journal</h2>${items.length ? items.map((e) => `
    <div class="item"><button class="link" data-file="${esc(e.file)}">
      <div class="item-head"><b>${fmtDate(e.date)}${e.mode === "veille" ? " · veille" : ""}${e.milestone ? " · bilan" : ""}</b>
      <span class="small muted">${e.mode === "trading" ? `${e.n_exec} exéc. · ${e.n_orders} ordres${e.n_bold_orders ? ` · ${e.n_bold_orders} audacieux` : ""}` : ""}${e.n_rule_changes ? ` · ${e.n_rule_changes} règle(s)` : ""}${e.n_errors ? ` · <span class="neg">${e.n_errors} erreur(s)</span>` : ""}</span></div>
      <div class="muted small">${esc(e.view)}…</div></button></div>`).join("") : `<p class="empty">Journal vide.</p>`}</div>`;
  document.querySelectorAll("#tab-journal [data-file]").forEach((b) => b.addEventListener("click", () => openDay(b.dataset.file)));
}

async function openDay(file) {
  const e = await getJSON("journal/" + file);
  $("#day-title").textContent = `${fmtDate(e.date)}${e.mode === "veille" ? " · veille" : ""}`;
  const parts = [];
  if (e.portfolio?.total) parts.push(`<p>Portefeuille à la clôture : <b>${eur(e.portfolio.total)}</b> <span class="${cls(Number(e.portfolio.return_pct))}">(${pct(Number(e.portfolio.return_pct))})</span>${e.milestone ? ` — fin du mois ${e.milestone} : bilan publié` : ""}</p>`);
  if (e.errors?.length) parts.push(`<h3 class="neg">Erreurs</h3>${e.errors.map((x) => `<p class="small">${esc(x)}</p>`).join("")}`);
  if (e.executions?.length) parts.push(`<h3>Exécutions à l'ouverture</h3>${e.executions.map((x) =>
    `<p class="small">${sideChip(x.side)} ${esc(x.ticker)} : ${x.filled ? `${x.qty} à ${eur(x.price, 4)} (frais ${eur(x.fees)})` : `<span class="neg">non exécuté : ${esc(x.reason)}</span>`}${x.filled && x.reason ? ` <span class="muted">(${esc(x.reason)})</span>` : ""}</p>`).join("")}`);
  if (e.chef) parts.push(`<h3>Vue du chef</h3><p>${esc(e.chef.market_view)}</p>${e.chef.no_trade_reason ? `<p class="muted">Pas d'ordre : ${esc(e.chef.no_trade_reason)}</p>` : ""}`);
  if (e.research) parts.push(`<h3>Recherche web</h3>${researchHtml(e.research)}`);
  if (e.week_plan) parts.push(`<h3>Plan de la semaine</h3>${planHtml(e.week_plan)}`);
  if (e.budget_skips?.length) parts.push(`<p class="small muted">⏸ Économisé (budget) : ${esc(e.budget_skips.map((s) => `${s.role} (${s.reason})`).join(" ; "))}</p>`);
  const L = e.learning;
  if (L) {
    const lp = [];
    if (e.daily_review?.review) lp.push(`<p class="small"><b>Revue de la veille</b> : ${esc(e.daily_review.review)}</p>`);
    if (e.weekly_review?.summary) lp.push(`<p class="small"><b>Revue hebdomadaire</b> : ${esc(e.weekly_review.summary)}</p>
      ${e.weekly_review.biases?.length ? `<p class="small muted">Biais : ${esc(e.weekly_review.biases.join(" ; "))}</p>` : ""}`);
    if (L.playbook_changes?.length) lp.push(`<p class="small"><b>Règles</b></p>${L.playbook_changes.map((c) => `<p class="small">• <b>${esc(c.rule || "–")}</b> ${esc(c.op)}${c.confidence ? " " + confChip(c.confidence) : ""} : ${esc(c.text)} <span class="muted">(${esc(c.by)})</span></p>`).join("")}`);
    if (L.predictions_resolved?.length) lp.push(`<p class="small"><b>Prédictions évaluées</b></p>${L.predictions_resolved.map((p) => `<p class="small">• ${esc(p.id)} ${esc(p.ticker)} : <b class="${p.hit ? "pos" : "neg"}">${p.hit ? "réussie" : "ratée"}</b> (${pct(p.return_pct)})</p>`).join("")}`);
    if (L.predictions_added?.length) lp.push(`<p class="small"><b>Nouvelles prédictions</b> : ${L.predictions_added.map((p) => `${esc(p.ticker)} ${dirTxt(p)}`).join(" · ")}</p>`);
    const misc = [L.dossiers_built?.length && `dossiers 6 mois : ${L.dossiers_built.join(", ")}`, L.notes_updated?.length && `notes mises à jour : ${L.notes_updated.join(", ")}`,
      L.insights_added && `${L.insights_added} connaissance(s) ajoutée(s)`, L.agenda_added && `${L.agenda_added} événement(s) à l'agenda`].filter(Boolean);
    if (misc.length) lp.push(`<p class="small muted">${esc(misc.join(" · "))}</p>`);
    if (lp.length) parts.push(`<h3>Apprentissage du jour</h3>${lp.join("")}`);
  }
  if (e.final_orders?.length) parts.push(`<h3>Ordres retenus</h3>${e.final_orders.map((o) => `<div class="item">${sideChip(o.side)} <b>${o.qty}</b> ${tkLink(o.ticker)}${who(o.ticker)}
    <p class="small">${esc(o.thesis)}</p>
    ${(o.catalysts || []).map((c) => `<p class="small">📰 <b>${esc(c.title)}</b> <span class="muted">(${esc(c.date)}, ${esc(c.source_id)})</span> → ${esc(c.link)}</p>`).join("")}
    ${o.prediction ? `<p class="small">Prédiction : ${dirTxt(o.prediction)}${o.rules_applied?.length ? ` · règles ${esc(o.rules_applied.join(", "))}` : ""}</p>` : ""}
    <p class="small muted">Sortie : ${esc(o.exit_plan)}</p></div>`).join("")}`);
  if (e.refused?.length) parts.push(`<h3>Refusés</h3>${e.refused.map((o) => `<p class="small">${sideChip(o.side)} ${esc(o.ticker)} — <span class="chip warn">${esc(o.by)}</span>${esc(o.reason)}</p>`).join("")}`);
  if (e.risk?.comment) parts.push(`<h3>Gestionnaire de risque</h3><p class="small">${esc(e.risk.comment)}</p>`);
  const bd = e.bold;
  if (bd) {
    const bx = [];
    if (bd.portfolio?.total) bx.push(`<p class="small">Portefeuille : <b>${eur(bd.portfolio.total)}</b> <span class="${cls(Number(bd.portfolio.return_pct))}">(${pct(Number(bd.portfolio.return_pct))} depuis son départ)</span></p>`);
    if (bd.executions?.length) bx.push(bd.executions.map((x) => `<p class="small">${sideChip(x.side)} ${esc(x.ticker)} : ${x.filled ? `${x.qty} à ${eur(x.price, 4)}` : `<span class="neg">non exécuté : ${esc(x.reason)}</span>`}</p>`).join(""));
    if (bd.chef) bx.push(`<p class="small">${esc(bd.chef.market_view)}</p>${bd.chef.no_trade_reason && !bd.final_orders?.length ? `<p class="small muted">Pas d'ordre : ${esc(bd.chef.no_trade_reason)}</p>` : ""}`);
    if (bd.final_orders?.length) bx.push(bd.final_orders.map((o) => `<div class="item">${sideChip(o.side)} <b>${o.qty}</b> ${tkLink(o.ticker)}${who(o.ticker)}
      <p class="small">${esc(o.thesis)}</p>${(o.catalysts || []).map((c) => `<p class="small">📰 <b>${esc(c.title)}</b> <span class="muted">(${esc(c.date)})</span></p>`).join("")}
      ${o.prediction ? `<p class="small">Prédiction : ${dirTxt(o.prediction)}</p>` : ""}<p class="small muted">Sortie : ${esc(o.exit_plan)}</p></div>`).join(""));
    if (bd.refused?.length) bx.push(bd.refused.map((o) => `<p class="small">${sideChip(o.side)} ${esc(o.ticker)} — <span class="chip warn">${esc(o.by)}</span>${esc(o.reason)}</p>`).join(""));
    if (bd.risk?.comment) bx.push(`<p class="small muted">Risque : ${esc(bd.risk.comment)}</p>`);
    parts.push(`<h3>Équipe audacieuse</h3>${bx.join("")}`);
  }
  const m = e.market_analysis;
  if (m) parts.push(`<h3>Analyste marché</h3><p class="small">${esc(m.summary)}</p>${m.opportunities.map((o) => `<p class="small">• <b>${esc(o.ticker)}</b> : ${esc(o.thesis)} <span class="muted">(risques : ${esc(o.risks)})</span></p>`).join("")}`);
  const n = e.news_analysis;
  if (n) parts.push(`<h3>Analyste actualité</h3><p class="small">${esc(n.summary)}</p>${n.by_company.map((c) => `<p class="small">• <b>${esc(c.ticker || c.company)}</b> <span class="chip">${esc(c.impact)}</span>${esc(c.why)}</p>`).join("")}`);
  if (e.news?.length) parts.push(`<details><summary>${e.news.length} actualités lues</summary>${e.news.map((i) => `<p class="small">[${esc(i.id)}] <a href="${esc(safeUrl(i.link))}" target="_blank" rel="noopener">${esc(i.title)}</a> <span class="muted">${esc(i.source)}</span></p>`).join("")}</details>`);
  if (e.llm_calls?.length) parts.push(`<p class="muted small">Appels LLM : ${e.llm_calls.map((c) => `${esc(c.role)} (${esc(c.model)}, ${c.duration_s}s)`).join(", ")}</p>`);
  $("#day-body").innerHTML = parts.join("") || `<p class="empty">Rien à afficher.</p>`;
  $("#day-dialog").showModal();
}

// --- Agents : qui a tourné au dernier run, et sur les 7 derniers ---------------
const AG_STATUS = { ok: ["✓ OK", "pos"], error: ["✗ Erreur", "neg"], skipped: ["– non requis", "muted"], budget: ["⏸ économisé", "muted"] };
const AG_DOT = { ok: "var(--pos)", error: "var(--neg)", skipped: "var(--line)", budget: "var(--s-benchmark)" };
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");

// --- Réglage du budget depuis la PWA (mode, pause) --------------------------------
// Écrit dans Supabase via une fonction protégée par un code ; le run du PC applique le choix au prochain passage.
const CODE_KEY = "pea:settingsCode";
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };

async function fetchSettings() {
  try {
    const r = await fetch(`${SUPABASE.url}/rest/v1/pea_settings?select=data,updated_at&key=eq.budget`, { headers: { apikey: SUPABASE.key }, cache: "no-store" });
    if (!r.ok) return null;
    const rows = await r.json();
    return rows[0] || null;
  } catch { return null; }
}

async function setBudget(mode, pause) {
  const msg = $("#set-msg");
  const code = lsGet(CODE_KEY) || ($("#set-code")?.value || "").trim();
  if (!code) { msg.textContent = "Entre ton code de réglage."; msg.className = "small neg"; return; }
  msg.textContent = "Enregistrement…"; msg.className = "small muted";
  try {
    const r = await fetch(`${SUPABASE.url}/rest/v1/rpc/pea_set_mode`, {
      method: "POST", headers: { apikey: SUPABASE.key, "Content-Type": "application/json" },
      body: JSON.stringify({ p_code: code, p_mode: mode, p_pause: pause }),
    });
    const j = await r.json().catch(() => ({}));
    if (j.ok) {
      lsSet(CODE_KEY, code);
      state.settings = { data: { mode: j.mode, pause: j.pause }, updated_at: new Date().toISOString() };
      renderAgents();
      const m2 = $("#set-msg"); m2.textContent = "✓ Enregistré. Appliqué au prochain run (18h)."; m2.className = "small pos";
    } else {
      if (j.error === "Code invalide.") lsSet(CODE_KEY, null);
      msg.textContent = j.error || "Échec de l'enregistrement.";
      msg.className = "small neg";
      if (j.error === "Code invalide.") renderAgents();
    }
  } catch { msg.textContent = "Pas de connexion : réessaie."; msg.className = "small neg"; }
}

function settingsControls(u) {
  const chosen = state.settings?.data || { mode: u.mode, pause: u.pause };
  const names = { eco: "Économe", normal: "Normal", large: "Large" };
  const pending = chosen.mode !== u.mode || !!chosen.pause !== !!u.pause;
  const hasCode = !!lsGet(CODE_KEY);
  return `<h3>Choisir le mode</h3>
    <div class="seg" role="group" aria-label="Mode du budget">${Object.keys(u.presets).map((k) =>
      `<button data-mode="${k}" class="${k === chosen.mode ? "on" : ""}">${esc(names[k] || k)}</button>`).join("")}</div>
    <label class="pause"><input type="checkbox" id="set-pause" ${chosen.pause ? "checked" : ""}> ⏸ Pause (aucun appel à Claude)</label>
    ${hasCode ? "" : `<input type="password" id="set-code" class="code" placeholder="Code de réglage" autocomplete="off">`}
    <div id="set-msg" class="small muted">${pending ? `Choix : <b>${esc(names[chosen.mode] || chosen.mode)}${chosen.pause ? " + pause" : ""}</b> — appliqué au prochain run (18h). Actuellement : ${esc(names[u.mode] || u.mode)}${u.pause ? " + pause" : ""}.` : `Mode actuel : <b>${esc(names[u.mode] || u.mode)}</b>${u.pause ? " (en pause)" : ""}.`}</div>
    ${hasCode ? `<p class="small"><a href="#" id="forget-code">Oublier le code sur cet appareil</a></p>` : ""}`;
}

document.addEventListener("click", (ev) => {
  const t = ev.target;
  if (t.closest?.("[data-mode]") && state.usage) {
    ev.preventDefault();
    setBudget(t.closest("[data-mode]").dataset.mode, !!$("#set-pause")?.checked);
  } else if (t.id === "forget-code") {
    ev.preventDefault(); lsSet(CODE_KEY, null); renderAgents();
  }
});
document.addEventListener("change", (ev) => {
  if (ev.target.id === "set-pause" && state.usage) {
    const chosen = state.settings?.data?.mode || state.usage.mode;
    setBudget(chosen, ev.target.checked);
  }
});

// --- Consommation de l'abonnement ------------------------------------------------
function renderUsage() {
  const u = state.usage;
  if (!u) return "";
  // Les montants du journal de consommation sont en dollars (unité du CLI) : on les affiche en euros.
  const rate = u.eur?.rate ?? 0.92;
  const cost = (x) => eur(Number(x) * rate);
  const kt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(".", ",")} M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const bar = (v, cap) => {
    const p = cap ? v / cap : 0, c = p >= 1 ? "var(--neg)" : p >= 0.6 ? "var(--s-benchmark)" : "var(--pos)";
    return `<div class="bar"><div style="width:${Math.min(100, p * 100)}%;background:${c}"></div></div>`;
  };
  const t = u.today, w = u.week;
  const per = u.per_usd || { in: 180000, out: 23000 };
  const tokPerUsd = per.in + per.out;
  const tok = (d) => `≈ ${kt(Math.round(d * tokPerUsd))} tokens`;            // dollars → tokens, d'après ta consommation réelle
  const modeNames = { eco: "Économe", normal: "Normal", large: "Large" };
  const modes = u.presets ? `<h3>Mode du budget</h3><div class="table-wrap"><table>
      <tr><th>Mode</th><th class="num">Jour</th><th class="num">Week-end</th><th class="num">Semaine</th></tr>
      ${Object.entries(u.presets).map(([k, p]) => `<tr${k === u.mode ? ' class="cur"' : ""}><td><b>${esc(modeNames[k] || k)}</b>${k === u.mode ? ' <span class="chip">actuel</span>' : ""}</td>
        <td class="num">${cost(p.daily_usd)}<div class="muted small">≈ ${kt(Math.round(p.daily_usd * tokPerUsd))}</div></td>
        <td class="num">${cost(p.weekend_usd)}<div class="muted small">≈ ${kt(Math.round(p.weekend_usd * tokPerUsd))}</div></td>
        <td class="num">${cost(p.weekly_usd)}<div class="muted small">≈ ${kt(Math.round(p.weekly_usd * tokPerUsd))}</div></td></tr>`).join("")}</table></div>
      <p class="muted small">Sous chaque montant : l'équivalent en tokens (lus + écrits). <b>Économe</b> laisse de la place à tes autres projets ; <b>large</b> n'a pas à se priver de la recherche web.</p>
      ${settingsControls(u)}` : "";
  const typical = u.typical_day_usd
    ? `<p class="small">📏 <b>Repère</b> : un jour de bourse typique coûte <b>${cost(u.typical_day_usd)}</b> (${tok(u.typical_day_usd)}), d'après tes ${u.days_measured} jour(s) mesuré(s). Les plafonds sont des garde-fous, pas la dépense attendue.</p>` : "";
  const names = Object.fromEntries((state.agents?.agents || []).map((a) => [a.key, a.name]));
  const roles = Object.entries(w.by_role).sort((a, b) => b[1] - a[1]);
  const maxDay = Math.max(u.limits.weekend_usd, ...u.days.map((d) => d.usd));
  const bars = u.days.map((d) => `<div class="b" title="${esc(fmtDate(d.date))} : ${cost(d.usd)}, ${kt(d.tokens_in)} → ${kt(d.tokens_out)} tokens">
      <i style="height:${Math.max(2, (d.usd / maxDay) * 100)}%;background:${d.usd >= (new Date(d.date + "T12:00:00").getDay() % 6 === 0 ? u.limits.weekend_usd : u.limits.daily_usd) ? "var(--neg)" : "var(--accent)"}"></i>
      <span>${new Date(d.date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "narrow" })}</span></div>`).join("");
  const hits = u.quota_hits.slice(-3).map((h) => `<p class="small neg">⚠️ Quota Claude atteint le ${esc(new Date(h.ts).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}${h.reset ? ` (reset ${esc(h.reset)})` : ""}</p>`).join("");
  return `<div class="card"><div class="card-head"><h2>Consommation de l'abonnement</h2><span class="muted small">en €, équivalent API</span></div>
    ${u.pause ? `<p class="neg small"><b>⏸ En pause</b> : aucun appel à Claude (budget.pause dans config.yaml).</p>` : ""}
    <div class="usage-row"><span>Aujourd'hui</span><b>${cost(t.usd)}</b><span class="muted small">sur ${cost(t.cap)} (${tok(t.cap)}) · utilisé : ${kt(t.tokens_in)} lus → ${kt(t.tokens_out)} écrits · ${t.calls} appels${t.failed ? `, ${t.failed} échoué(s)` : ""}</span></div>${bar(t.usd, t.cap)}
    <div class="usage-row"><span>Cette semaine</span><b>${cost(w.usd)}</b><span class="muted small">sur ${cost(w.cap)} (${tok(w.cap)}) · utilisé : ${kt(w.tokens_in)} lus → ${kt(w.tokens_out)} écrits</span></div>${bar(w.usd, w.cap)}
    ${hits}${typical}${modes}
    <h3>14 derniers jours</h3><div class="bars">${bars || `<p class="empty">Pas encore de données.</p>`}</div>
    <h3>Cette semaine, par agent</h3>${roles.length ? `<div class="table-wrap"><table>${roles.map(([k, v]) => `<tr><td>${esc(names[k] || k)}</td><td class="num">${cost(v)}</td><td class="num muted">${w.usd ? Math.round((v / w.usd) * 100) : 0} %</td></tr>`).join("")}</table></div>` : `<p class="empty">Aucun appel cette semaine.</p>`}
    <p class="muted small">Total depuis le début : ${cost(u.total.usd)} (${kt(u.total.tokens_in)} → ${kt(u.total.tokens_out)} tokens, ${u.total.calls} appels).
    Les montants sont l'« équivalent API » : le prix qu'auraient ces appels au tarif API, converti en euros (${u.eur?.date ? `taux ${esc(u.eur.source)} du ${esc(fmtDate(u.eur.date))} : 1 $ = ${rate.toLocaleString("fr-FR", { maximumFractionDigits: 4 })} €` : `taux approximatif : 1 $ ≈ ${rate.toLocaleString("fr-FR")} €`}). Il pondère les modèles (Opus pèse plus que Sonnet) : c'est la meilleure mesure de ce que ce projet prélève sur ton abonnement ; tu ne paies rien de plus, c'est inclus. Ton quota réel n'est pas lisible et il est partagé avec tes autres projets : ce projet s'arrête de lui-même aux plafonds (${cost(u.limits.daily_usd)} par jour de bourse, ${cost(u.limits.weekend_usd)} le week-end, ${cost(u.limits.weekly_usd)} par semaine). Les tâches optionnelles (recherche web, dossiers, revue hebdomadaire) s'arrêtent dès ${Math.round(u.limits.tier3_share * 100)} % du budget du jour ; le chef et le risque ne sont jamais coupés.
    Les « ≈ tokens » sont calculés d'après ta consommation réelle (lus + écrits par euro dépensé), donc ce sont des ordres de grandeur. Le choix du mode et la pause se font plus haut, avec ton code de réglage ; ils s'appliquent au prochain run.</p></div>`;
}

// --- Plan de la semaine et recherches du week-end ----------------------------------
function planHtml(p) {
  const ev = p.key_events.map((e) => `<p class="small">📅 <b>${e.date ? esc(fmtDate(e.date)) : "date à préciser"}</b> · ${esc(e.event)}${e.tickers?.length ? ` <span class="muted">(${esc(e.tickers.join(", "))})</span>` : ""}<br><span class="muted">${esc(e.impact)}</span></p>`).join("");
  return `<p class="small">${esc(p.outlook)}</p><p class="small"><b>Lundi</b> : ${esc(p.monday_plan)}</p><p class="small"><b>Cash</b> : ${esc(p.cash_policy)}</p>
    ${ev}${p.scenarios.map((s) => `<p class="small">→ <b>${esc(s.event)}</b> : si ${esc(s.if)}, ${esc(s.then)}</p>`).join("")}
    ${p.watchlist.map((x) => `<p class="small">👁 ${tkLink(x.ticker)}${prof(x.ticker) ? ` <span class="muted">(${esc(prof(x.ticker).name)})</span>` : ""} : ${esc(x.why)} <span class="muted">(entrée si ${esc(x.entry_condition)})</span></p>`).join("")}
    ${p.risks.length ? `<p class="small muted">Risques : ${esc(p.risks.join(" ; "))}</p>` : ""}`;
}

function researchHtml(r) {
  return `<p class="small">${esc(r.summary)}</p>${r.findings.map((f) => `<div class="item small"><div class="item-head"><b>${esc(f.topic)}</b>
    <span class="chip">${esc(f.impact)}</span></div><div>${esc(f.summary)}</div>
    <div class="muted">${esc(f.horizon)} · confiance ${esc(f.confidence)}${f.tickers?.length ? ` · ${esc(f.tickers.join(", "))}` : ""}</div>
    ${f.sources.map((s) => `<div>🔗 <a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener">${esc(s.title || s.url)}</a> <span class="muted">${esc(s.date || "")}</span></div>`).join("")}</div>`).join("")}
    ${r.not_found?.length ? `<p class="small muted">Rien de fiable trouvé sur : ${esc(r.not_found.join(" ; "))}</p>` : ""}`;
}

function renderAgents() {
  const a = state.agents;
  if (!a) { $("#tab-agents").innerHTML = renderOrg() + renderUsage() + `<div class="card"><p class="empty">Le tableau des agents apparaîtra après le prochain run.</p></div>`; return; }
  const llm = a.agents.filter((x) => x.kind === "llm"), code = a.agents.filter((x) => x.kind === "code");
  const count = (s) => a.agents.filter((x) => x.status === s).length;
  const hist = (k) => a.history.map((h) => `<i title="${esc(fmtDate(h.date))} : ${esc(AG_STATUS[h.states[k]]?.[0] || "–")}" style="background:${AG_DOT[h.states[k]] || AG_DOT.skipped}"></i>`).join("");
  const kt = (n) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
  const row = (x) => {
    const [label, c] = AG_STATUS[x.status];
    const idle = x.status === "skipped" || x.status === "budget";
    const detail = idle ? esc(x.desc)
      : [x.seconds != null && x.kind === "llm" ? `${x.seconds} s` : "", x.tokens_in ? `${kt(x.tokens_in)} → ${kt(x.tokens_out)} tokens` : ""].filter(Boolean).map(esc).join(" · ");
    return `<tr><td><b>${esc(x.name)}</b>${x.model ? ` <span class="chip">${esc(x.model)}</span>` : ""}
      <div class="muted small">${idle ? detail : esc(x.desc)}</div>
      ${!idle && detail ? `<div class="muted small">${detail}</div>` : ""}
      ${x.note ? `<div class="small muted">⏸ ${esc(x.note)}</div>` : ""}
      ${x.error ? `<div class="neg small">${esc(x.error)}</div>` : ""}</td>
      <td class="nowrap ${c}"><b>${label}</b></td><td class="dots">${hist(x.key)}</td></tr>`;
  };
  const head = `<tr><th>Agent</th><th>Dernier run</th><th>${a.history.length} derniers</th></tr>`;
  const d = a.last_run;
  $("#tab-agents").innerHTML = renderOrg() + `<div class="card"><div class="card-head"><h2>Le détail, agent par agent</h2>
    <span class="muted small">${llm.length} agents IA · ${code.length} modules de code</span></div>
    <p class="small">Dernier run : <b>${esc(fmtDate(d.date))}</b>${d.mode === "veille" ? " (veille)" : ""} —
    <b class="pos">${count("ok")} ont tourné</b>, ${count("skipped")} non requis,
    ${count("budget") ? `${count("budget")} économisé(s) pour le budget, ` : ""}<b class="${count("error") ? "neg" : ""}">${count("error")} en erreur</b>.</p>
    <h3>Agents IA (Claude)</h3><div class="table-wrap"><table>${head}${llm.map(row).join("")}</table></div>
    <h3>Modules de code (déterministes)</h3><div class="table-wrap"><table>${head}${code.map(row).join("")}</table></div>
    <p class="muted small">« Non requis » = l'agent n'avait rien à faire ce jour-là (ex. le gestionnaire de risque n'intervient que s'il y a des ordres ; la revue hebdomadaire, la recherche web et le plan ont lieu le week-end). « Économisé » = appel sauté pour respecter le budget (ni erreur ni oubli). Un point par run, du plus ancien au plus récent : vert = OK, rouge = erreur, gris = non requis.</p></div>` + renderUsage();
}

// --- Apprentissage : playbook, calibration, agenda, connaissances ---------------
const CONF_CLS = { "confirmée": "pos", "probable": "", "hypothèse": "muted", "contestée": "neg" };
const confChip = (c) => `<span class="chip ${CONF_CLS[c] || ""}">${esc(c)}</span>`;
const dirTxt = (p) => `${p.direction === "up" ? "hausse" : "baisse"} ≥ ${p.move_pct} % en ${p.horizon_sessions} séance(s), proba ${Math.round(p.probability * 100)} %`;

function renderLearning() {
  const k = state.knowledge;
  if (!k) { $("#tab-learning").innerHTML = `<div class="card"><p class="empty">La base de connaissances apparaîtra après le premier run.</p></div>`; return; }
  const cards = [];

  if (k.weekplan) cards.push(`<div class="card"><div class="card-head"><h2>Plan de la semaine</h2><span class="muted small">établi le ${esc(fmtDate(k.weekplan.date))}</span></div>${planHtml(k.weekplan)}</div>`);
  if (k.research) cards.push(`<div class="card"><div class="card-head"><h2>Recherche du week-end</h2><span class="muted small">${esc(fmtDate(k.research.date))} · sources web</span></div>${researchHtml(k.research)}</div>`);

  const c = k.calibration;
  cards.push(`<div class="card"><h2>Calibration des prédictions</h2>${c.n ? `
    <p>${c.n} prédictions évaluées · probabilité annoncée <b>${c.announced} %</b> · réussite réelle
    <b class="${c.observed >= c.announced - 10 ? "pos" : "neg"}">${c.observed} %</b> · Brier ${c.brier} <span class="muted small">(0 = parfait, 0,25 = hasard)</span></p>
    <div class="table-wrap"><table><tr><th>Confiance</th><th class="num">Nb</th><th class="num">Annoncé</th><th class="num">Observé</th></tr>
    ${c.buckets.map((b) => `<tr><td>${esc(b.range)}</td><td class="num">${b.n}</td><td class="num">${b.announced} %</td><td class="num">${b.observed} %</td></tr>`).join("")}</table></div>`
    : `<p class="empty">Aucune prédiction arrivée à échéance pour l'instant.</p>`}</div>`);

  const active = k.playbook.filter((r) => r.status === "active");
  const order = { "confirmée": 0, "probable": 1, "hypothèse": 2, "contestée": 3 };
  const ruleHtml = (r) => {
    const s = r.evidence.filter((e) => e.kind === "support").length, x = r.evidence.length - s;
    const eff = r.effect ? ` · appliquée ${r.effect.n}× : ${r.effect.hits}/${r.effect.n} réussies, ${pct(r.effect.avg_return)} en moyenne` : "";
    return `<div class="item"><div class="item-head"><div><b>${esc(r.id)}</b> ${confChip(r.confidence)}</div>
      <span class="muted small">${s} pour / ${x} contre · depuis ${fmtDate(r.created)}</span></div>
      <p class="small">${esc(r.text)}</p><div class="muted small">portée ${esc(r.scope)}${eff}</div>
      <details><summary>Historique et cas</summary>${r.history.map((h) => `<p class="small">${fmtDate(h.date)} · ${esc(h.by)} : ${esc(h.change)}${h.reason ? ` — <span class="muted">${esc(h.reason)}</span>` : ""}</p>`).join("")}
      ${r.evidence.map((e) => `<p class="small muted">${e.kind === "support" ? "✓" : "✗"} ${fmtDate(e.date)} ${esc(e.origin)} ${esc(e.note)}</p>`).join("")}</details></div>`;
  };
  const retired = k.playbook.filter((r) => r.status !== "active");
  cards.push(`<div class="card"><div class="card-head"><h2>Playbook (règles apprises)</h2><span class="muted small">${active.length} active(s)</span></div>
    ${active.length ? active.sort((a, b) => order[a.confidence] - order[b.confidence]).map(ruleHtml).join("") : `<p class="empty">Aucune règle pour l'instant.</p>`}
    ${retired.length ? `<details><summary>${retired.length} règle(s) retirée(s)</summary>${retired.map(ruleHtml).join("")}</details>` : ""}</div>`);

  const log = k.log.slice().reverse().slice(0, 40);
  cards.push(`<div class="card"><h2>Évolution des règles</h2>${log.length ? log.map((l) => `<div class="item small">
    <div class="item-head"><span><b>${esc(l.rule || "–")}</b> ${esc(l.op)}${l.confidence ? " " + confChip(l.confidence) : ""}</span><span class="muted">${fmtDate(l.date)} · ${esc(l.by)}</span></div>
    <div>${esc(l.text)}</div>${l.reason ? `<div class="muted">${esc(l.reason)}</div>` : ""}</div>`).join("") : `<p class="empty">Aucun changement pour l'instant.</p>`}</div>`);

  const preds = k.predictions.slice().reverse();
  const open = preds.filter((p) => p.status === "open"), done = preds.filter((p) => p.status === "resolved").slice(0, 20);
  const predHtml = (p) => `<div class="item small"><div class="item-head"><span><b>${esc(p.id)}</b> ${tkLink(p.ticker)}${prof(p.ticker) ? ` <span class="muted">(${esc(prof(p.ticker).name)})</span>` : ""} <span class="muted">${esc(p.kind)}</span></span>
    <span>${p.status === "resolved" ? `<b class="${p.hit ? "pos" : "neg"}">${p.hit ? "✓ réussie" : "✗ ratée"}</b> ${pct(p.return_pct)}` : `échéance ${fmtDate(p.target_date)}`}</span></div>
    <div>${dirTxt(p)}${p.rules?.length ? ` · règles ${esc(p.rules.join(", "))}` : ""}</div><div class="muted">${esc(p.thesis).slice(0, 220)}</div></div>`;
  cards.push(`<div class="card"><h2>Registre des prédictions</h2>
    <h3>En cours (${open.length})</h3>${open.map(predHtml).join("") || `<p class="empty">Aucune.</p>`}
    <h3>Évaluées</h3>${done.map(predHtml).join("") || `<p class="empty">Aucune.</p>`}</div>`);

  cards.push(`<div class="card"><h2>Agenda et scénarios</h2>${k.agenda.length ? k.agenda.slice(0, 30).map((e) => `<div class="item small">
    <div class="item-head"><b>${e.date ? fmtDate(e.date) : "date à préciser"}</b><span class="muted">${esc((e.tickers || []).join(", "))}</span></div>
    <div>${esc(e.event)}</div>${e.impact ? `<div class="muted">${esc(e.impact)}</div>` : ""}
    ${(e.scenarios || []).map((s) => `<div>→ si ${esc(s.if)} : ${esc(s.then)}</div>`).join("")}</div>`).join("") : `<p class="empty">Agenda vide.</p>`}</div>`);

  const ins = k.insights.filter((i) => i.status === "active").reverse();
  cards.push(`<div class="card"><h2>Connaissances accumulées</h2>${ins.length ? ins.map((i) => `<p class="small"><span class="chip">${esc(i.kind)}</span><b>${esc(i.subject)}</b> : ${esc(i.text)} <span class="muted">(${fmtDate(i.date)}, ${esc(i.by)})</span></p>`).join("") : `<p class="empty">Aucune pour l'instant.</p>`}</div>`);

  const notes = Object.entries(k.notes).sort((a, b) => (b[1].updated || "").localeCompare(a[1].updated || ""));
  cards.push(`<div class="card"><h2>Dossiers et notes</h2>${notes.length ? notes.map(([key, n]) => `<details><summary>${esc(key)}${n.sector ? ` · ${esc(n.sector)}` : ""} <span class="muted">(${n.updated ? fmtDate(n.updated) : "–"})</span></summary>
    ${n.history_6m ? `<p class="small"><b>Historique 6 mois</b><br>${esc(n.history_6m).replace(/\n/g, "<br>")}</p>` : ""}
    ${n.outlook ? `<p class="small"><b>Perspectives</b> : ${esc(n.outlook)}</p>` : ""}
    ${n.text ? `<p class="small"><b>Note courante</b> : ${esc(n.text)}</p>` : ""}</details>`).join("") : `<p class="empty">Aucun dossier pour l'instant.</p>`}</div>`);

  $("#tab-learning").innerHTML = cards.join("");
}

function renderLessons() {
  const pms = state.pms.slice().reverse();
  $("#tab-lessons").innerHTML = `<div class="card"><h2>Post-mortems</h2>${pms.length ? pms.map((p) => `<div class="item">
    <div class="item-head"><b>${esc(p.ticker)}</b><span class="${cls(Number(p.pnl))}">${eur(p.pnl)} (${pct(Number(p.pnl_pct))})</span></div>
    <div class="muted small">${fmtDate(p.open_date)} → ${fmtDate(p.close_date)} · ETF sur la période ${p.benchmark_pct == null ? "–" : pct(Number(p.benchmark_pct))}</div>
    <p class="small"><b>Leçon :</b> ${esc(p.lesson)}</p>
    <details><summary>Prévu / constaté</summary><p class="small">${esc(p.expected)}</p><p class="small">${esc(p.happened)}</p></details></div>`).join("")
    : `<p class="empty">Aucune position clôturée pour l'instant.</p>`}</div>`;
}

// Progression mois par mois : rendement du mois (hors versements) de l'équipe, de l'ETF Monde et du hasard
function monthlyCard(months) {
  if (!months?.length) return "";
  const KEYS = [["agents", "Équipe"], ["benchmark", "ETF Monde"], ["random_large", "Aléatoire large"], ["livret_a", "Livret A"]];
  const W = Math.max(280, $("#tab-report").clientWidth - 40), H = 190, T = 22, B = 30, L = 8, R = 8;
  const vals = months.flatMap((m) => KEYS.map(([k]) => m.books[k] ?? 0)).concat(0);
  let hi = Math.max(...vals), lo = Math.min(...vals);
  const pad = Math.max((hi - lo) * 0.15, 0.5); hi += pad; lo -= pad;
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const gw = (W - L - R) / months.length, bw = Math.min(26, (gw - 14) / KEYS.length);
  const bars = months.map((m, i) => {
    const x0 = L + i * gw + (gw - bw * KEYS.length) / 2;
    return KEYS.map(([k], j) => {
      const v = m.books[k] ?? 0, top = Math.min(y(v), y(0)), h = Math.max(Math.abs(y(v) - y(0)), 1);
      return `<rect x="${(x0 + j * bw).toFixed(1)}" y="${top.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${css("--s-" + k)}"/>
        <text x="${(x0 + j * bw + bw / 2 - 1).toFixed(1)}" y="${(v >= 0 ? top - 4 : top + h + 11).toFixed(1)}" text-anchor="middle" class="bar-val">${v > 0 ? "+" : ""}${v.toFixed(1)}</text>`;
    }).join("") + `<text x="${(L + i * gw + gw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">Mois ${m.month}${m.partial ? " (en cours)" : ""}</text>`;
  }).join("");
  const axis = `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="${css("--line")}" stroke-width="1.5"/>`;
  const legend = KEYS.map(([k, n]) => `<span style="--c:${css("--s-" + k)}">${n}</span>`).join("");
  const last = months.at(-1), prev = months.at(-2);
  const sgn = (v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}`;
  let verdict = `<p class="small muted">Premier mois : la comparaison d'un mois à l'autre sera possible dès le mois 2.</p>`;
  if (prev) {
    const d = last.vs_etf - prev.vs_etf;
    verdict = `<p class="small">L'écart de l'équipe avec l'ETF Monde passe de <b class="${cls(prev.vs_etf)}">${sgn(prev.vs_etf)} pt</b> (mois ${prev.month}) à
      <b class="${cls(last.vs_etf)}">${sgn(last.vs_etf)} pt</b> (mois ${last.month}${last.partial ? ", en cours" : ""}) : <b>${Math.abs(d) < 0.3 ? "stable" : d > 0 ? "l'équipe progresse" : "l'équipe recule"}</b>.
      Le marché, lui (ETF Monde), a fait ${sgn(prev.books.benchmark)} % puis ${sgn(last.books.benchmark)} % : ${last.books.benchmark < prev.books.benchmark ? "un mois plus difficile" : "un mois plus favorable"}.</p>`;
  }
  const rows = months.map((m) => `<tr><td>Mois ${m.month}${m.partial ? " <span class='muted small'>(en cours)</span>" : ""}<div class="muted small">${fmtDate(m.from)} → ${fmtDate(m.to)}</div></td>
    ${KEYS.map(([k]) => `<td class="num ${cls(m.books[k] ?? 0)}">${pct(m.books[k] ?? 0)}</td>`).join("")}
    <td class="num ${cls(m.vs_etf)}"><b>${sgn(m.vs_etf)} pt</b></td></tr>`).join("");
  return `<div class="card"><div class="card-head"><h2>Progression mois par mois</h2><span class="muted small">hors versements</span></div>
    <div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Rendement de chaque mois">${axis}${bars}</svg></div><div class="legend">${legend}</div>
    ${verdict}<div class="table-wrap"><table><tr><th>Mois</th>${KEYS.map(([, n]) => `<th class="num">${n}</th>`).join("")}<th class="num">Écart équipe − ETF</th></tr>${rows}</table></div>
    <p class="small muted">« Écart » = ce qui vient des choix de l'équipe : le rendement du mois moins celui de l'ETF Monde. Si l'ETF Monde baisse mais que l'équipe baisse moins, c'est positif même sans gain.</p></div>`;
}

function renderReport() {
  const r = state.report, monthly = monthlyCard(state.summary?.monthly);
  if (!r) { $("#tab-report").innerHTML = `${monthly}<div class="card"><p class="empty">Le premier bilan sera publié à la fin du premier mois. La simulation continue ensuite.</p></div>`; return; }
  const s = r.stats, a = r.analysis;
  const list = (xs) => xs.map((x) => `<li>${esc(x)}</li>`).join("");
  const trades = (ts) => ts.map((t) => `<li>${esc(t.ticker)} (${esc(t.open_date)} → ${esc(t.close_date)}) : <span class="${cls(Number(t.pnl))}">${eur(t.pnl)} (${pct(Number(t.pnl_pct))})</span></li>`).join("");
  $("#tab-report").innerHTML = `${monthly}<div class="card"><h2>Bilan du mois ${r.month || ""} <span class="muted small">du ${fmtDate(s.start)} au ${fmtDate(s.as_of)}</span></h2>
    <div class="table-wrap"><table><tr><th>Livre</th><th class="num">Valeur</th><th class="num">Perf.</th><th class="num">Frais</th></tr>
    ${Object.values(s.books).map((b) => `<tr><td>${esc(b.label)}</td><td class="num">${eur(b.total)}</td><td class="num ${cls(Number(b.return_pct))}">${pct(Number(b.return_pct))}</td><td class="num">${eur(b.fees)}</td></tr>`).join("")}</table></div>
    ${s.themes ? `<h3>Domaines du monde ce mois-ci</h3><p class="small">Monde ${pct(s.themes.world)}. En tête : ${s.themes.best.map((x) => `<b>${esc(x.name)}</b> <span class="pos">${pct(x.perf)}</span>`).join(", ")}.
      En bas : ${s.themes.worst.map((x) => `<b>${esc(x.name)}</b> <span class="neg">${pct(x.perf)}</span>`).join(", ")}.
      ${s.themes.leader_changed == null ? "" : s.themes.leader_changed ? `Le domaine en tête a changé (avant : ${esc(s.themes.previous_leader)}).` : "Le domaine en tête est le même que le mois d'avant."}</p>` : ""}
    <h3>Meilleurs trades</h3><ul class="small">${trades(s.best_trades) || "<li>–</li>"}</ul>
    <h3>Pires trades</h3><ul class="small">${trades(s.worst_trades) || "<li>–</li>"}</ul>
    ${a ? `<h3>Verdict</h3><p>${esc(a.verdict)}</p>${a.progression ? `<h3>Progression d'un mois à l'autre</h3><p class="small">${esc(a.progression)}</p>` : ""}<h3>Ce qui a fonctionné</h3><ul class="small">${list(a.what_worked)}</ul>
    <h3>Ce qui n'a pas fonctionné</h3><ul class="small">${list(a.what_failed)}</ul><h3>Frais</h3><p class="small">${esc(a.fees_impact)}</p>
    <h3>Fonctionnement de l'équipe</h3><p class="small">${esc(a.process)}</p><h3>Leçons</h3><ul class="small">${list(a.lessons)}</ul>`
    : `<p class="neg small">Analyse rédigée indisponible : ${esc(r.analysis_error)}</p>`}</div>`;
}

// --- Navigation --------------------------------------------------------------
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button, .tab").forEach((x) => x.classList.remove("active"));
  b.classList.add("active");
  $("#tab-" + b.dataset.tab).classList.add("active");
}));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => state.summary && renderChart());
let resizeTimer;
addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => state.summary && renderChart(), 150); });
// Données rafraîchies quand l'app revient au premier plan (après 2 min)
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && (!state.loadedAt || Date.now() - state.loadedAt > 120000)) load();
});

// --- Mises à jour de l'app (service worker) -----------------------------------
let swReg;
$("#refresh").addEventListener("click", () => { swReg?.update().catch(() => {}); load(); });
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then((reg) => {
    swReg = reg;
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => {
        if (w.state === "installed" && navigator.serviceWorker.controller) offerUpdate(w);
      });
    });
  }).catch(() => {});
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloading) { reloading = true; location.reload(); } });
}

function offerUpdate(worker) {
  const bar = $("#update");
  bar.hidden = false;
  bar.querySelector("button").onclick = () => worker.postMessage("skipWaiting");
}

load();
