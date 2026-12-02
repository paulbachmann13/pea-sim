import json
import pytest
from test_daily import sim  # noqa: F401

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


def small_doc():
    dates = ["2026-06-05", "2026-10-30", "2026-11-13", "2026-11-27", "2026-12-04"]
    up = {"id": "up", "name": "Montée", "desc": "d", "stocks": [{"t": "U1", "name": "U1", "s": [10, 10, 10, 11, 12]},
                                                              {"t": "U2", "name": "U2", "s": [20, 20, 20, 22, 24]}]}
    down = {"id": "dn", "name": "Baisse", "desc": "d", "stocks": [{"t": "D1", "name": "D1", "s": [10, 12, 12, 11, 9]},
                                                                {"t": "D2", "name": "D2", "s": [5, 6, 6, 5.5, 4.5]}]}
    return {"as_of": "2026-12-04", "dates": dates, "themes": [down, up], "reference": {"name": "Monde", "s": [100, 100, 100, 100, 102]}}


def test_months_back_and_basket_perf():
    assert themes.months_back("2026-12-04", 1) == "2026-11-04" and themes.months_back("2026-01-31", 2) == "2025-11-28"
    rows, ref = themes.perf_table(small_doc(), "2026-11-13", "2026-12-04")
    assert [r["id"] for r in rows] == ["up", "dn"] and rows[0]["perf"] == 20.0 and rows[1]["perf"] == -25.0 and ref == 2.0


def test_momentum_text_flags_accelerating_domains():
    txt = themes.momentum_text(small_doc())
    assert "Montée : 1 mois +20.0 %" in txt and "accélère" in txt and "sans jamais proposer un titre hors du screener" in txt
    assert themes.momentum_text(None) == ""


def test_month_leader_change():
    out = themes.themes_for_month(small_doc(), "2026-11-13", "2026-12-04", ("2026-06-05", "2026-10-30"))
    assert out["best"][0]["name"] == "Montée" and out["worst"][0]["name"] == "Baisse" and out["world"] == 2.0
    assert out["previous_leader"] == "Baisse" and out["leader_changed"] is True      # le leader a changé


def test_market_analyst_and_bilan_receive_the_domains(sim):
    import json
    root = sim["root"]
    (root / "docs" / "data").mkdir(parents=True, exist_ok=True)
    (root / "docs" / "data" / "themes.json").write_text(json.dumps(small_doc()), encoding="utf-8")
    from datetime import datetime
    sim["go"]("2026-11-16")
    market = [p for r, p in sim["llm"].calls if r == "market"][-1]
    assert "Domaines du monde (contexte)" in market and "Montée" in market
    sim["go"]("2026-12-16")
    md = (root / "journal" / "rapport-mois-1.md").read_text(encoding="utf-8")
    assert "Domaines du monde ce mois-ci" in md and "Livret A" in md
    report = [p for r, p in sim["llm"].calls if r == "report"][-1]
    assert "Domaines du monde ce mois-ci" in report
