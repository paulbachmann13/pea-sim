"""Rapport de fin de simulation : chiffres (compta déterministe) + analyse rédigée par un LLM.

Usage manuel (rapport provisoire, sans LLM) : python -m sim.report [--llm]
"""
import json
import sys
from decimal import Decimal

from . import agents
from . import market_calendar as mc
from .decide import milestone_ends
from .themes import themes_for_month
from .journal import Journal, digest, write_json
from .livret import label, livret_series
from .ledger import Ledger, round_trips, summary
from .llm import LLMError, claude_cli
from .money import cents

LABELS = {"agents": "Équipe d'agents", "agents_lowcost": "Agents, grille low-cost",
          "benchmark": "ETF Monde (buy & hold)", "random": "Aléatoire (4 titres)",
          "random_large": "Aléatoire large (20 titres)",
          "bold": "Équipe audacieuse"}


def trades_with_marks(led: Ledger, store, as_of: str) -> list[dict]:
    """Allers-retours ; les positions encore ouvertes sont valorisées à la clôture de `as_of`."""
    trips = round_trips(led.fills())
    for t in trips:
        if not t["closed"]:
            px = store.last_close(t["ticker"], as_of)
            value = px * t["held"] if px is not None else Decimal("0")
            t["pnl"] = t["sold"] + value - t["bought"] - t["fees"]
            t["pnl_pct"] = (t["pnl"] / t["bought"] * 100).quantize(Decimal("0.01"))
            t["close_date"] = f"ouverte ({as_of})"
    return trips


def monthly_table(cfg: dict, ledgers: dict[str, Ledger], as_of: str, extra: dict | None = None) -> list[dict]:
    """Rendement de chaque mois de simulation (pondéré par le temps, hors versements) pour chaque livre, et écart de
    l'équipe avec l'ETF Monde (= ce qui vient de ses choix) et avec le hasard. Le mois en cours est « partiel »."""
    start = ledgers["agents"].start_date()
    if not start:
        return []
    series = {b: s for b, led in ledgers.items() if (s := led.performance_series())} | (extra or {})

    def cum(b: str, d: str | None) -> float:                    # performance cumulée (en %) à la clôture de `d`
        pts = [p["twr_pct"] for p in series[b] if d and p["date"] <= d]
        return float(pts[-1]) if pts else 0.0

    rows, prev = [], None
    for k, (_, last) in enumerate(milestone_ends(start, as_of, cfg), 1):
        to = min(last, as_of)
        books = {b: round(((1 + cum(b, to) / 100) / (1 + cum(b, prev) / 100) - 1) * 100, 2) for b in series}
        rnd = [books[b] for b in ("random", "random_large") if b in books]
        rows.append({"month": k, "from": prev or start, "to": to, "partial": as_of < last, "books": books,
                     "vs_etf": round(books["agents"] - books["benchmark"], 2),
                     "vs_livret": round(books["agents"] - books["livret_a"], 2) if "livret_a" in books else None,
                     "vs_random": round(books["agents"] - sum(rnd) / len(rnd), 2) if rnd else None})
        prev = to
    return rows


def _themes_of_month(doc, cfg, ledgers, as_of: str, month: int | None) -> dict | None:
    """Domaines du monde sur le mois du bilan (et changement de leader par rapport au mois précédent)."""
    if not doc or not cfg:
        return None
    rows = monthly_table(cfg, ledgers, as_of)
    k = (month or len(rows)) - 1
    if not 0 <= k < len(rows):
        return None
    prev = (rows[k - 1]["from"], rows[k - 1]["to"]) if k else None
    return themes_for_month(doc, rows[k]["from"], rows[k]["to"], prev)


def compute_stats(ledgers: dict[str, Ledger], store, journal: Journal, as_of: str, cfg: dict | None = None,
                  month: int | None = None, themes_doc: dict | None = None) -> dict:
    books = {}
    for b, led in ledgers.items():
        st = led.state()
        s = summary(st, store.marks(list(st.positions), as_of))
        if led.twr_last_pct() is not None:
            s["return_pct"] = led.twr_last_pct()                  # indépendante des versements
        books[b] = {"label": LABELS[b], "total": str(cents(s["total"])), "return_pct": f"{s['return_pct']:.2f}",
                    "fees": str(s["fees_paid"]), "dividends": str(s["dividends"]), "n_fills": len(led.fills()),
                    "final_positions": {t: p.qty for t, p in st.positions.items()}}
    if ledgers["agents"].start_date() and cfg:
        ls = livret_series(cfg, ledgers["agents"])
        books["livret_a"] = {"label": label(cfg, as_of), "total": str(cents(ls[-1]["total"])),
                             "return_pct": f"{ls[-1]['twr_pct']:.2f}", "fees": "0", "dividends": "0", "n_fills": 0,
                             "final_positions": {}}
    trips = trades_with_marks(ledgers["agents"], store, as_of)
    ranked = sorted(trips, key=lambda t: t["pnl"], reverse=True)
    keep = ("trade_id", "ticker", "open_date", "close_date", "qty_bought", "avg_buy", "avg_sell", "fees", "pnl", "pnl_pct")

    def slim(t):
        return {k: (str(t[k]) if isinstance(t[k], Decimal) else t[k]) for k in keep}

    rejections = ledgers["agents"].rejections()
    days = [journal.read_day(d) for d in journal.trading_days()]
    return {
        "as_of": as_of, "start": ledgers["agents"].start_date(), "books": books,
        "best_trades": [slim(t) for t in ranked[:3]], "worst_trades": [slim(t) for t in ranked[::-1][:3]],
        "all_trades": [slim(t) for t in trips],
        "orders_decided": sum(len(e.get("final_orders", [])) for e in days),
        "refused_by_validation": sum(1 for r in rejections if r["stage"] in ("decision", "execution")),
        "blocked_by_risk": sum(1 for r in rejections if r["stage"] == "risk"),
        "llm_errors": sum(len(e.get("errors", [])) for e in days),
        "sessions": len(mc.sessions_between(ledgers["agents"].start_date(), as_of)),
        "themes": _themes_of_month(themes_doc, cfg, ledgers, as_of, month),
        "monthly": monthly_table(cfg, ledgers, as_of, {"livret_a": livret_series(cfg, ledgers["agents"])}) if cfg else [],
    }


def to_markdown(stats: dict, analysis: dict | None, month: int | None = None) -> str:
    head = f"Bilan du mois {month}" if month else "Rapport provisoire"
    lines = [f"# {head} — simulation PEA du {stats['start']} au {stats['as_of']}", "",
             "| Livre | Valeur finale | Performance | Frais | Dividendes | Exécutions |", "|---|---|---|---|---|---|"]
    for b in stats["books"].values():
        lines.append(f"| {b['label']} | {b['total']} € | {b['return_pct']} % | {b['fees']} € | {b['dividends']} € | {b['n_fills']} |")
    if stats.get("monthly"):
        lines += ["", "## Mois par mois (rendement du mois, hors versements)", "",
                  "| Mois | Équipe | ETF Monde | Aléatoire large | Écart équipe − ETF |", "|---|---|---|---|---|"]
        for m in stats["monthly"]:
            b = m["books"]
            lines.append(f"| {m['month']}{' (en cours)' if m['partial'] else ''} | {b['agents']:+.2f} % | "
                         f"{b['benchmark']:+.2f} % | {b.get('random_large', 0):+.2f} % | {m['vs_etf']:+.2f} points |")
    th = stats.get("themes")
    if th:
        names = lambda xs: ", ".join(f"{x['name']} ({x['perf']:+.1f} %)" for x in xs)
        lines += ["", "## Domaines du monde ce mois-ci", "",
                  f"Monde : {th['world']:+.1f} % — en tête : {names(th['best'])} — en bas : {names(th['worst'])}."]
        if th.get("leader_changed") is not None:
            lines.append("Le domaine en tête a changé (avant : " + th["previous_leader"] + ")." if th["leader_changed"]
                         else "Le domaine en tête est le même que le mois d'avant (" + th["previous_leader"] + ").")
    lines += ["", f"Ordres décidés : {stats['orders_decided']} — refusés par les contrôles : "
              f"{stats['refused_by_validation']} — bloqués par le risque : {stats['blocked_by_risk']} — "
              f"erreurs LLM : {stats['llm_errors']}", ""]
    for title, key in (("Meilleurs trades", "best_trades"), ("Pires trades", "worst_trades")):
        lines.append(f"## {title}")
        lines += [f"- {t['ticker']} ({t['open_date']} → {t['close_date']}) : {t['pnl']} € ({t['pnl_pct']} %)"
                  for t in stats[key]] or ["- (aucun)"]
        lines.append("")
    if analysis:
        lines += ["## Verdict", analysis["verdict"], "", "## Ce qui a fonctionné"]
        lines += [f"- {x}" for x in analysis["what_worked"]]
        lines += ["", "## Ce qui n'a pas fonctionné"] + [f"- {x}" for x in analysis["what_failed"]]
        lines += ["", "## Progression d'un mois à l'autre", analysis.get("progression", "")]
        lines += ["", "## Frais", analysis["fees_impact"], "", "## Fonctionnement de l'équipe", analysis["process"],
                  "", "## Leçons"] + [f"- {x}" for x in analysis["lessons"]]
    return "\n".join(lines) + "\n"


def build_report(cfg: dict, ledgers: dict[str, Ledger], store, journal: Journal, as_of: str,
                 llm=claude_cli, with_llm: bool = True, month: int | None = None, themes_doc: dict | None = None) -> dict:
    """Bilan du mois `month` (rapport-mois-N), ou rapport provisoire si `month` est None."""
    stats = compute_stats(ledgers, store, journal, as_of, cfg, month, themes_doc)
    analysis, error = None, None
    if with_llm:
        try:
            analysis, _ = agents.report_writer(
                cfg, stats=json.dumps(stats["books"], ensure_ascii=False, indent=1),
                trades=json.dumps(stats["all_trades"], ensure_ascii=False, indent=1),
                monthly=json.dumps(stats["monthly"], ensure_ascii=False, indent=1),
                themes=json.dumps(stats["themes"], ensure_ascii=False, indent=1) if stats.get("themes") else "",
                postmortems=json.dumps(journal.postmortems(), ensure_ascii=False, indent=1),
                journal="\n\n".join(digest(journal.read_day(d)) for d in journal.trading_days()), llm=llm)
        except LLMError as e:
            error = str(e)
    report = {"stats": stats, "analysis": analysis, "analysis_error": error, "month": month}
    name = f"rapport-mois-{month}" if month else "rapport-provisoire"
    write_json(journal.root / f"{name}.json", report)
    (journal.root / f"{name}.md").write_text(to_markdown(stats, analysis, month), encoding="utf-8")
    if error:
        raise LLMError(f"analyse du rapport indisponible : {error}")
    return report


def main():
    from .config import ROOT, load_config
    from .daily import open_env
    from .data import PriceStore

    cfg = load_config()
    env = open_env(cfg, ROOT)
    store = PriceStore(ROOT / cfg["data"]["market_db"])
    as_of = env.agents.last_snapshot_date()
    if not as_of:
        sys.exit("La simulation n'a pas encore démarré.")
    build_report(cfg, env.ledgers, store, env.journal, as_of, with_llm="--llm" in sys.argv, month=None)
    print((env.journal.root / "rapport-provisoire.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
