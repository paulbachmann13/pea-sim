"""Bulletin du chef audacieux : retour factuel sur ses propres résultats, relu avant de décider.

Tout est recalculé depuis le journal, le registre et les cours (aucun état en plus, aucune donnée future) :
les prédictions passées comptent donc dès le début, et la calibration de l'équipe prudente n'est pas touchée."""
from .knowledge import calibration_text, evaluate_prediction
from .ledger import Ledger, round_trips
from .market_calendar import next_session
from .money import D, cents


def bold_predictions(journal, store, as_of: str, bench: str) -> list[dict]:
    """Prédictions du chef audacieux (ordres retenus ou refusés, surveillance) arrivées à échéance."""
    out = []
    for day in journal.trading_days():
        if day >= as_of:
            continue
        b = journal.read_day(day).get("bold") or {}
        chef = b.get("chef") or {}
        rows = [*b.get("final_orders", []), *b.get("refused", []), *chef.get("watch_predictions", [])]
        exec_date = next_session(day)
        for o in rows:
            p = o.get("prediction")
            if not p:
                continue
            target = exec_date                              # exec_date = 1re séance de l'horizon
            for _ in range(p["horizon_sessions"] - 1):
                target = next_session(target)
            if target > as_of:
                continue
            item = {**p, "date": day, "ticker": o["ticker"].strip().upper(), "target_date": target}
            if evaluate_prediction(item, store, as_of, bench):
                out.append(item)
    return sorted(out, key=lambda p: p["target_date"])


def positions_text(ledger: Ledger, store, as_of: str) -> str:
    """Résultat net de chaque ligne, frais déduits : clôturée, ou valorisée au dernier cours si ouverte."""
    lines = []
    for t in round_trips(ledger.fills()):
        value = t["sold"]
        if not t["closed"]:
            value += D(store.marks([t["ticker"]], as_of)[t["ticker"]]) * t["held"]
        gain = value - t["bought"] - t["fees"]
        state = f"clôturée le {t['close_date']}" if t["closed"] else "ouverte"
        lines.append(f"- {t['ticker']} (depuis le {t['open_date']}, {state}) : {cents(gain):+} € net "
                     f"({gain / t['bought'] * 100:+.2f} %), frais {cents(t['fees'])} €")
    return "\n".join(lines) or "(aucune position pour l'instant)"


def bold_scorecard(journal, ledger: Ledger, store, as_of: str, bench: str, return_pct) -> str:
    start = ledger.start_date()
    b0, b1 = store.last_close(bench, start), store.last_close(bench, as_of)
    versus = ""
    if b0 and b1:
        br = (b1 / b0 - 1) * 100
        versus = (f"Depuis le {start} : ton équipe {D(return_pct):+.2f} %, ETF Monde {br:+.2f} % "
                  f"(écart {D(return_pct) - br:+.2f} points).\n")
    preds = bold_predictions(journal, store, as_of, bench)
    caution = f"\nMoins de 10 cas ({len(preds)}) : ne change pas encore tes probabilités pour ça." if 0 < len(preds) < 10 else ""
    return (f"C'est une mesure pour corriger ton jugement, pas un score à maximiser. Peu de cas = peu fiable.\n"
            f"{versus}Tes lignes :\n{positions_text(ledger, store, as_of)}\n"
            f"Tes prédictions : {calibration_text(preds)}{caution}")
