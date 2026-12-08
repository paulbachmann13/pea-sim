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
            themes.append({"id": th["id"], "name": th["name"], "desc": th["desc"], "stocks": stocks,
                           "pea": th.get("pea") or []})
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


# --- Lecture des domaines (contexte pour les agents et pour le bilan) -----------------------------------------

def months_back(day: str, months: int) -> str:
    y, m, d = (int(x) for x in day.split("-"))
    k = y * 12 + (m - 1) - months
    y, m = divmod(k, 12)
    return f"{y:04d}-{m + 1:02d}-{min(d, 28):02d}"


def _at(dates: list[str], day: str) -> int:
    """Dernier index dont la date est <= `day` (0 si la période demandée commence avant les données)."""
    i = 0
    for n, d in enumerate(dates):
        if d <= day:
            i = n
    return i


def basket_perf(stocks: list[dict], i0: int, i1: int) -> float | None:
    """Performance (%) d'un panier à parts égales entre deux dates, sur les titres cotés aux deux."""
    r = [s["s"][i1] / s["s"][i0] - 1 for s in stocks if s["s"][i0] is not None and s["s"][i1] is not None]
    return round(sum(r) / len(r) * 100, 2) if r else None


def perf_table(doc: dict, start: str, end: str) -> tuple[list[dict], float | None]:
    """Domaines classés du meilleur au moins bon entre `start` et `end`, et performance du Monde sur la période."""
    dates = doc["dates"]
    i0, i1 = _at(dates, start), _at(dates, end)
    rows = [{"id": t["id"], "name": t["name"], "perf": basket_perf(t["stocks"], i0, i1)} for t in doc["themes"]]
    rows = sorted((r for r in rows if r["perf"] is not None), key=lambda r: -r["perf"])
    ref = basket_perf([{"s": doc["reference"]["s"]}], i0, i1) if doc["reference"].get("s") else None
    return rows, ref


def momentum(doc: dict) -> list[dict]:
    """Performance 1 / 3 / 6 mois de chaque domaine, avec « accélère » ou « s'essouffle » (même règle que la PWA)."""
    end, out = doc["dates"][-1], {}
    ref = {m: perf_table(doc, months_back(end, m), end)[1] for m in (1, 3, 6)}
    for m in (1, 3, 6):
        for r in perf_table(doc, months_back(end, m), end)[0]:
            out.setdefault(r["id"], {"id": r["id"], "name": r["name"]})[f"{m}m"] = r["perf"]
    for v in out.values():
        r1, r6 = v.get("1m"), v.get("6m")
        v["tag"] = ""
        if r1 is not None and r6 is not None:
            if r1 >= 5 and r1 > 2 * (r6 / 6) and r1 > (ref[1] or 0) + 3:
                v["tag"] = "accélère"
            elif r6 >= 10 and r1 < 0:
                v["tag"] = "s'essouffle"
    return sorted(out.values(), key=lambda v: -(v.get("1m") or -1e9)) + [{"name": "Monde (référence)", **{f"{m}m": ref[m] for m in (1, 3, 6)}, "tag": ""}]


def momentum_text(doc: dict | None) -> str:
    """Contexte « domaines du monde » donné à l'analyste marché."""
    if not doc or not doc.get("themes"):
        return ""
    f = lambda x: "n/d" if x is None else f"{x:+.1f} %"
    rows = momentum(doc)
    pea = {t["id"]: t.get("pea") or [] for t in doc["themes"]}
    lines = [f"- {v['name']} : 1 mois {f(v.get('1m'))} | 3 mois {f(v.get('3m'))} | 6 mois {f(v.get('6m'))}"
             + (f"  → {v['tag']}" if v["tag"] else "")
             + (f"\n    titres PEA du domaine : {', '.join(pea[v['id']])}" if pea.get(v.get("id")) else "")
             for v in rows]
    return (f"Domaines du monde au {doc['as_of']} (paniers de ~6 grandes entreprises mondiales à parts égales, cours en euros), "
            "classés par performance sur 1 mois. CONTEXTE seulement : tu n'achètes que des titres éligibles PEA du screener ; "
            "cherche si un domaine qui accélère ou s'essouffle éclaire un titre de l'univers (ex. pétrole → TotalEnergies, "
            "banques → BNP) et dis-le, sans jamais proposer un titre hors du screener. Les titres PEA des domaines en "
            "tête ou qui accélèrent sont ajoutés au screener (listes « dom-… ») : compare-les entre eux.\n"
            + "\n".join(lines))


def themes_for_month(doc: dict | None, frm: str, to: str, prev: tuple[str, str] | None) -> dict | None:
    """Domaines du mois (de `frm` à `to`) : meilleurs, moins bons, et changement de leader par rapport au mois d'avant."""
    if not doc or not doc.get("themes"):
        return None
    rows, ref = perf_table(doc, frm, to)
    out = {"from": frm, "to": to, "world": ref, "best": rows[:3], "worst": rows[-3:][::-1], "leader_changed": None}
    if prev:
        prows, _ = perf_table(doc, *prev)
        if prows:
            out["previous_leader"] = prows[0]["name"]
            out["leader_changed"] = prows[0]["id"] != rows[0]["id"]
    return out


def domain_picks(doc: dict | None, n_domains: int = 4, per_domain: int = 4) -> dict[str, str]:
    """Titres PEA à ajouter au screener : ceux des domaines qui accélèrent, puis des meilleurs sur 1 et 3 mois.
    Renvoie {ticker: id du domaine} (l'ordre des titres de chaque domaine suit themes.yaml)."""
    if not doc or not doc.get("themes"):
        return {}
    rows = [v for v in momentum(doc) if v.get("id")]
    pea = {t["id"]: t.get("pea") or [] for t in doc["themes"]}
    ranked = [v["id"] for v in rows if v["tag"] == "accélère"]
    for key in ("1m", "3m"):
        ranked += [v["id"] for v in sorted(rows, key=lambda v: -(v.get(key) or -1e9))]
    out: dict[str, str] = {}
    for tid in dict.fromkeys(i for i in ranked if pea.get(i)):
        if len(set(out.values())) >= n_domains:
            break
        for t in pea[tid][:per_domain]:
            out.setdefault(t, tid)
    return out
