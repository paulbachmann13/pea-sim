import json

import pandas as pd

from sim import themes
from sim.themes import build, currency, refresh_themes

DAYS = pd.bdate_range("2026-08-03", "2026-11-30")


def closes():
    n = len(DAYS)
    return pd.DataFrame({"AAA.PA": [10.0 + 0.1 * i for i in range(n)],
                         "BBB": [20.0] * n,                              # en dollars
                         "NEW": [None] * (n - 30) + [5.0] * 30,         # introduite il y a 30 séances
                         "IWDA.AS": [100.0] * n, "EURUSD=X": [2.0] * n}, index=DAYS)


SPEC = {"reference": {"ticker": "IWDA.AS", "name": "Monde"},
        "themes": [{"id": "t", "name": "Test", "desc": "d",
                    "stocks": ["AAA.PA|Alpha", "BBB|Beta", "NEW|Nouveau", "ZZZ|Absent"]},
                   {"id": "seul", "name": "Trop petit", "desc": "d", "stocks": ["AAA.PA|Alpha"]}]}


def test_currency_from_suffix():
    assert [currency(t) for t in ("MC.PA", "NVDA", "NOVN.SW", "VWS.CO", "SAP.DE")] == ["EUR", "USD", "CHF", "DKK", "EUR"]


def test_build_converts_to_euros_and_keeps_weekly_points():
    doc = build(SPEC, closes(), "2026-11-30")
    assert doc["dates"][-1] == "2026-11-30" and doc["dates"][-2] == "2026-11-27"      # semaines + dernier jour
    assert [t["id"] for t in doc["themes"]] == ["t"]                                   # un domaine d'un seul titre est écarté
    by = {s["t"]: s for s in doc["themes"][0]["stocks"]}
    assert by["BBB"]["s"][-1] == 10.0                                                  # 20 USD / 2 = 10 €
    assert by["AAA.PA"]["s"][-1] > by["AAA.PA"]["s"][0] and by["NEW"]["s"][0] is None  # titre récent : début vide
    assert doc["dropped"] == ["ZZZ"] and doc["reference"]["s"][-1] == 100.0


def test_refresh_is_throttled_and_never_raises(tmp_path):
    (tmp_path / "docs" / "data").mkdir(parents=True)
    (tmp_path / "themes.yaml").write_text(
        "reference: {ticker: IWDA.AS, name: Monde}\nthemes:\n  - {id: t, name: T, desc: d, stocks: ['AAA.PA|A', 'BBB|B']}\n",
        encoding="utf-8")
    calls = []

    def fake(tickers):
        calls.append(tickers)
        return closes()

    assert refresh_themes({}, tmp_path, "2026-11-30", download_fn=fake) is True
    out = json.loads((tmp_path / "docs" / "data" / "themes.json").read_text(encoding="utf-8"))
    assert out["as_of"] == "2026-11-30" and "EURUSD=X" in calls[0]
    assert refresh_themes({}, tmp_path, "2026-11-30", download_fn=fake) is False      # déjà fait aujourd'hui
    assert len(calls) == 1

    def boom(tickers):
        raise RuntimeError("réseau coupé")
    assert refresh_themes({}, tmp_path, "2026-12-01", download_fn=boom, max_age_hours=0) is False   # ancienne version gardée
    assert json.loads((tmp_path / "docs" / "data" / "themes.json").read_text(encoding="utf-8"))["as_of"] == "2026-11-30"
