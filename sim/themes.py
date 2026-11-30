"""Domaines suivis (onglet « Domaines » de la PWA) : paniers de grandes entreprises par domaine, cours en euros.

Données : yfinance (clôtures ajustées sur 2 ans + taux de change). Aucun appel IA. Le fichier exporté contient les
clôtures hebdomadaires de chaque titre ; la PWA calcule elle-même la performance de chaque domaine sur la durée choisie
(1 mois, 3 mois, 6 mois, 1 an, 2 ans). Lecture seule : ce n'est pas un univers d'achat de la simulation.
"""
import logging
from datetime import datetime, timedelta
from pathlib import Path

import yaml

from .journal import read_json, write_json

log = logging.getLogger(__name__)
FX = {"USD": "EURUSD=X", "CHF": "EURCHF=X", "DKK": "EURDKK=X", "JPY": "EURJPY=X", "HKD": "EURHKD=X",
      "SEK": "EURSEK=X", "NOK": "EURNOK=X", "KRW": "EURKRW=X", "TWD": "EURTWD=X"}
EUR_SUFFIXES = {"PA", "AS", "BR", "LS", "IR", "MI", "MC", "DE", "HE", "VI"}
SUFFIX_CUR = {"SW": "CHF", "CO": "DKK", "ST": "SEK", "OL": "NOK", "T": "JPY", "HK": "HKD", "KS": "KRW", "TW": "TWD"}


def currency(ticker: str) -> str:
    suffix = ticker.rsplit(".", 1)[1] if "." in ticker else ""
    return "EUR" if suffix in EUR_SUFFIXES else SUFFIX_CUR.get(suffix, "USD")


def load_themes(root: Path) -> dict:
    return yaml.safe_load((root / "themes.yaml").read_text(encoding="utf-8"))


def download(tickers: list[str], years: int = 2):
    import yfinance as yf
    df = yf.download(tickers, period=f"{years}y", interval="1d", auto_adjust=True, progress=False, threads=True,
                     group_by="column")
    return df["Close"]


def build(spec: dict, closes, as_of: str) -> dict:
    """`closes` : DataFrame (dates × tickers) de clôtures en devise locale ; renvoie le document exporté."""
    import pandas as pd
    closes = closes.sort_index().ffill()
    closes.index = pd.DatetimeIndex(closes.index).tz_localize(None).normalize()
    fx = {c: closes[t] for c, t in FX.items() if t in closes}

    last = closes.index[-1]
    weekly = closes.resample("W-FRI").last().index              # une date par semaine + le dernier jour
    dates = sorted({*(d for d in weekly if d <= last), last})

    def series(ticker):
        raw = closes[ticker].dropna()
        if raw.empty:
            return None
        cur = currency(ticker)
        if cur != "EUR":
            if cur not in fx:
                return None
            raw = raw / fx[cur].reindex(raw.index).ffill().bfill()
        s = raw.reindex(raw.index.union(dates)).ffill().reindex(dates)
        first = raw.index[0]
        return [None if (d < first or pd.isna(v)) else round(float(v), 4) for d, v in zip(dates, s.values)]

    themes, dropped = [], []
    for th in spec["themes"]:
        stocks = []
        for item in th["stocks"]:
            t, name = item.split("|", 1)
            s = series(t) if t in closes else None
            if s is None or sum(v is not None for v in s) < 5:
                dropped.append(t)
                continue
            stocks.append({"t": t, "name": name, "s": s})
        if len(stocks) >= 2:
            themes.append({"id": th["id"], "name": th["name"], "desc": th["desc"], "stocks": stocks})
    ref = spec["reference"]
    ref_s = series(ref["ticker"]) if ref["ticker"] in closes else None
    if dropped:
        log.info("domaines : titres ignorés (introuvables) : %s", ", ".join(dropped))
    return {"as_of": as_of, "dates": [d.date().isoformat() for d in dates], "dropped": dropped,
            "reference": {"name": ref["name"], "s": ref_s}, "themes": themes}


def refresh_themes(cfg: dict, root: Path, today: str, download_fn=download, max_age_hours: float = 20) -> bool:
    """Met à jour docs/data/themes.json (au plus une fois par jour). Ne lève jamais : ce n'est pas essentiel."""
    out = root / "docs" / "data" / "themes.json"
    try:
        old = read_json(out, None)
        if old and old.get("fetched_at") and \
                datetime.now() - datetime.fromisoformat(old["fetched_at"]) < timedelta(hours=max_age_hours):
            return False
        spec = load_themes(root)
        tickers = sorted({i.split("|")[0] for th in spec["themes"] for i in th["stocks"]} | {spec["reference"]["ticker"]})
        doc = build(spec, download_fn(tickers + list(FX.values())), today)
        doc["fetched_at"] = datetime.now().isoformat(timespec="seconds")
        if not doc["themes"]:
            raise RuntimeError("aucune donnée de domaine")
        write_json(out, doc)
        return True
    except Exception:
        log.exception("domaines : mise à jour impossible (l'ancienne version est conservée)")
        return False
