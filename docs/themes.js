// Onglet « Domaines » : quels secteurs montent ou descendent, sur 1 mois à 2 ans. Lecture seule, chargé à l'ouverture.
// Les données (clôtures hebdomadaires en euros de ~6 grandes entreprises par domaine) viennent de themes.json ;
// la performance d'un domaine = panier à parts égales acheté au début de la période choisie.
const TH_HORIZONS = [["1m", "1 mois", 1], ["3m", "3 mois", 3], ["6m", "6 mois", 6], ["1y", "1 an", 12], ["2y", "2 ans", 24]];
const th = { data: null, horizon: "6m", agg: "mean", loading: false, error: null, open: new Set() };
try { th.horizon = localStorage.getItem("th-horizon") || "6m"; th.agg = localStorage.getItem("th-agg") || "mean"; } catch { /* stockage indisponible : on garde 6 mois */ }

function thStart(dates, months) {          // dernier index dont la date est <= (dernière date − `months` mois), sinon 0
  const end = new Date(dates.at(-1)); end.setMonth(end.getMonth() - months);
  const cut = end.toISOString().slice(0, 10);
  let i0 = 0;
  dates.forEach((d, i) => { if (d <= cut) i0 = i; });
  return i0;
}

// Panier à parts égales sur [i0, fin] : valeurs rebasées à 100 ; titres sans cours au début de la période écartés
function thBasket(stocks, i0, n) {
  const ok = stocks.filter((s) => s.s[i0] != null);
  if (!ok.length) return null;
  const out = [];
  for (let i = i0; i < n; i++) {
    const vals = ok.map((s) => (s.s[i] ?? s.s.slice(0, i + 1).reverse().find((v) => v != null)) / s.s[i0] * 100);
    if (th.agg === "median") {            // médiane : un titre extrême (ex. +400 %) ne tire plus tout le domaine
      vals.sort((a, b) => a - b);
      const h = vals.length >> 1;
      out.push(vals.length % 2 ? vals[h] : (vals[h - 1] + vals[h]) / 2);
    } else out.push(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  return { series: out, perf: out.at(-1) - 100, used: ok.length };
}

function thCompute() {
  const { dates, themes, reference } = th.data, n = dates.length;
  const perf = (months, stocks) => thBasket(stocks, thStart(dates, months), n)?.perf ?? null;
  const months = Object.fromEntries(TH_HORIZONS.map(([k, , m]) => [k, m]));
  const refStocks = reference.s ? [{ s: reference.s }] : [];
  const ref = (m) => (refStocks.length ? perf(m, refStocks) : null);
  const m = months[th.horizon];
  const rows = themes.map((t) => {
    const b = thBasket(t.stocks, thStart(dates, m), n);
    const r1 = perf(1, t.stocks), r6 = perf(6, t.stocks), ref1 = ref(1);
    let tag = "";
    if (r1 != null && r6 != null) {
      if (r1 >= 5 && r1 > 2 * (r6 / 6) && r1 > (ref1 ?? 0) + 3) tag = "accélère";
      else if (r6 >= 10 && r1 < 0) tag = "s'essouffle";
    }
    return { t, b, perf: b?.perf ?? null, tag };
  }).filter((r) => r.perf != null).sort((a, b) => b.perf - a.perf);
  return { rows, ref: ref(m), months: m, i0: thStart(dates, m), n };
}

function thSpark(basket, refSeries, up) {
  const W = 300, H = 64, all = basket.concat(refSeries || []);
  const lo = Math.min(...all), hi = Math.max(...all), y = (v) => 4 + (1 - (v - lo) / ((hi - lo) || 1)) * (H - 8);
  const path = (s) => s.map((v, i) => `${i ? "L" : "M"}${(i / (s.length - 1) * W).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="th-spark" role="img" aria-label="Évolution du domaine">
    <line x1="0" x2="${W}" y1="${y(100)}" y2="${y(100)}" stroke="${css("--line")}" stroke-dasharray="3 3"/>
    ${refSeries ? `<path d="${path(refSeries)}" fill="none" stroke="${css("--s-benchmark")}" stroke-width="1.5" stroke-dasharray="4 3"/>` : ""}
    <path d="${path(basket)}" fill="none" stroke="${css(up ? "--pos" : "--neg")}" stroke-width="2.2" stroke-linejoin="round"/></svg>`;
}

function renderThemes() {
  const el = $("#tab-themes");
  if (th.error) { el.innerHTML = `<div class="card"><p class="empty">Domaines indisponibles pour l'instant (${esc(th.error)}).</p></div>`; return; }
  if (!th.data) { el.innerHTML = `<div class="card"><p class="empty">Chargement des domaines…</p></div>`; return; }
  const { rows, ref, i0, n } = thCompute(), d = th.data;
  const refBasket = d.reference.s ? thBasket([{ s: d.reference.s }], i0, n) : null;
  const maxAbs = Math.max(...rows.map((r) => Math.abs(r.perf)), Math.abs(ref ?? 0), 1);
  const label = TH_HORIZONS.find(([k]) => k === th.horizon)[1];
  const chips = TH_HORIZONS.map(([k, l]) => `<button data-h="${k}" class="${k === th.horizon ? "on" : ""}">${l}</button>`).join("");
  const best = rows[0], worst = rows.at(-1);
  const sgn = (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
  const list = rows.map((r, i) => {
    const w = Math.max(Math.abs(r.perf) / maxAbs * 100, 1.5), vs = ref == null ? null : r.perf - ref;
    const stocks = r.t.stocks.map((s) => ({ ...s, p: s.s[i0] != null ? (s.s.at(-1) / s.s[i0] - 1) * 100 : null }))
      .sort((a, b) => (b.p ?? -1e9) - (a.p ?? -1e9));
    return `<details class="th-row" data-id="${esc(r.t.id)}" ${th.open.has(r.t.id) ? "open" : ""}>
      <summary><div class="th-head"><span class="th-rank">${i + 1}</span><span class="th-name">${esc(r.t.name)}
        ${r.tag ? `<span class="chip ${r.tag === "accélère" ? "buy" : "warn"}">${r.tag === "accélère" ? "🔥 accélère" : "🧊 s'essouffle"}</span>` : ""}</span>
        <b class="num ${cls(r.perf)}">${pct(r.perf)}</b></div>
        <div class="th-bar"><i class="${r.perf >= 0 ? "up" : "down"}" style="width:${w.toFixed(1)}%"></i></div>
        ${vs != null ? `<div class="muted small">${sgn(vs)} pt vs Monde</div>` : ""}</summary>
      <p class="small">${esc(r.t.desc)}</p>
      ${thSpark(r.b.series, refBasket?.series, r.perf >= 0)}
      <div class="muted small th-legend"><span class="${r.perf >= 0 ? "pos" : "neg"}">— ${esc(r.t.name)}</span>
        ${refBasket ? `<span style="color:${css("--s-benchmark")}">- - ${esc(d.reference.name)}</span>` : ""}</div>
      <div class="table-wrap"><table>${stocks.map((s) => `<tr><td>${esc(s.name)}<div class="muted small">${esc(s.t)}</div></td>
        <td class="num ${cls(s.p ?? 0)}">${s.p == null ? "–" : pct(s.p)}</td></tr>`).join("")}</table></div></details>`;
  }).join("");
  el.innerHTML = `<div class="card"><div class="card-head"><h2>Domaines</h2><span class="muted small">au ${fmtDate(d.as_of)}</span></div>
    <p class="small muted">Quels secteurs montent ou descendent ? Chaque domaine est un panier de 6 grandes entreprises (à parts égales,
    ou la valeur médiane au choix), cours en euros. Lecture seule : ce n'est pas un conseil d'achat.</p>
    <div class="seg" id="th-seg">${chips}</div>
    <div class="seg" id="th-agg"><button data-a="mean" class="${th.agg === "mean" ? "on" : ""}">Parts égales</button>
      <button data-a="median" class="${th.agg === "median" ? "on" : ""}">Médiane (sans titre extrême)</button></div>
    <div class="th-sum"><div><div class="muted small">${esc(d.reference.name)}</div><b class="${cls(ref ?? 0)}">${ref == null ? "–" : pct(ref)}</b></div>
      <div><div class="muted small">Meilleur domaine</div><b class="pos">${esc(best.t.name)}</b> <span class="small">${sgn(best.perf)} %</span></div>
      <div><div class="muted small">Plus faible</div><b class="neg">${esc(worst.t.name)}</b> <span class="small">${sgn(worst.perf)} %</span></div></div>
    <p class="small muted">Sur ${label}. Touche un domaine pour voir son évolution et ses entreprises.</p>${list}</div>`;
  el.querySelectorAll("#th-seg button").forEach((b) => b.addEventListener("click", () => {
    th.horizon = b.dataset.h;
    try { localStorage.setItem("th-horizon", th.horizon); } catch { /* sans importance */ }
    renderThemes();
  }));
  el.querySelectorAll("#th-agg button").forEach((b) => b.addEventListener("click", () => {
    th.agg = b.dataset.a;
    try { localStorage.setItem("th-agg", th.agg); } catch { /* sans importance */ }
    renderThemes();
  }));
  el.querySelectorAll("details.th-row").forEach((x) => x.addEventListener("toggle", () => {
    x.open ? th.open.add(x.dataset.id) : th.open.delete(x.dataset.id);
  }));
}

async function openThemes() {
  renderThemes();
  if (th.loading || (th.data && Date.now() - th.at < 10 * 60 * 1000)) return;
  th.loading = true;
  try {
    th.data = await getJSON("themes.json"); th.at = Date.now(); th.error = null;
  } catch (e) {
    th.error = e.message || "erreur";
  } finally {
    th.loading = false;
    renderThemes();
  }
}
document.querySelector('[data-tab="themes"]')?.addEventListener("click", openThemes);
