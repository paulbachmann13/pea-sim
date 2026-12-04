"""Livret A de comparaison : « et si l'argent était resté sur un Livret A ? ».

Mêmes versements, aux mêmes dates que l'équipe d'agents, rémunérés au taux réglementaire en vigueur (liste
`livret_a.rates` de config.yaml, avec la date d'effet). Approximation : intérêts calculés au prorata des jours
calendaires et capitalisés à chaque clôture (la vraie règle : quinzaines, capitalisation au 31 décembre).
Un versement est supposé arriver après la clôture de sa date, comme pour les autres portefeuilles. Sans impôt.
"""
from datetime import date
from decimal import Decimal

from .money import D


def rate_on(cfg: dict, day: str) -> Decimal:
    """Taux annuel (en %) en vigueur à `day`."""
    rates = sorted(cfg["livret_a"]["rates"], key=lambda r: str(r["from"]))
    current = rates[0]["rate"]
    for r in rates:
        if str(r["from"]) <= day:
            current = r["rate"]
    return D(current)


def stale_notice(cfg: dict, today: str) -> str | None:
    """Rappel (sans alerte) quand une révision du taux a eu lieu depuis la dernière date saisie : le taux est révisé au
    1er février et au 1er août ; il faut alors ajouter la ligne dans `livret_a.rates` (même si le taux ne change pas)."""
    last = max(str(r["from"]) for r in cfg["livret_a"]["rates"])
    year = int(last[:4])
    nxt = next(d for d in (f"{year}-02-01", f"{year}-08-01", f"{year + 1}-02-01") if d > last)
    if today < nxt:
        return None
    return (f"Le taux du Livret A a pu changer au {nxt} : la comparaison utilise encore {rate_on(cfg, today)} %. "
            f"Dis à Claude le nouveau taux (ou ajoute-le dans config.yaml, livret_a.rates).")


def label(cfg: dict, as_of: str) -> str:
    r = rate_on(cfg, as_of)
    return f"Livret A ({str(r).replace('.', ',')} %)"


def livret_series(cfg: dict, agents) -> list[dict]:
    """Même forme que `Ledger.performance_series()` : date, total, flow (versement) et twr_pct cumulé."""
    deposits = agents.deposit_events()
    out, prev_d, prev_v, idx = [], None, None, Decimal("1")
    for d, _ in agents.daily_values():
        flow = Decimal("0")
        if prev_v is None:                                     # 1re clôture : le capital initial est déjà là
            v = sum((a for dd, a in deposits if dd <= d), Decimal("0"))
        else:
            flow = sum((a for dd, a in deposits if prev_d < dd <= d), Decimal("0"))
            days = (date.fromisoformat(d) - date.fromisoformat(prev_d)).days
            growth = rate_on(cfg, prev_d) / 100 * days / 365
            v = prev_v * (1 + growth) + flow
            idx *= 1 + growth
        out.append({"date": d, "total": v, "flow": flow, "twr_pct": (idx - 1) * 100})
        prev_d, prev_v = d, v
    return out
