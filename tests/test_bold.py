"""Équipe audacieuse : même simulation, autre chef, son propre portefeuille."""
import json

from sim import daily
from sim.journal import Journal
from sim.scorecard import bold_predictions
from sim.money import D
from sim.screener import select
from test_agents_decide import chef_with
from test_daily import sim  # noqa: F401  (fixture de simulation complète)


def test_bold_team_decides_and_executes_on_its_own_book(sim):
    go, root, llm = sim["go"], sim["root"], sim["llm"]
    llm.answers["bold"] = lambda p: (chef_with(("BBB.PA", "BUY", 10), source="n2026-11-16")
                                     if "Décision du 2026-11-16" in p else chef_with())
    env = daily.open_env(sim["cfg"], root)
    r = go("2026-11-16")
    assert env.ledgers["bold"].state().cash == D(1000)                       # même mise que l'équipe prudente
    bold_prompt = [p for role, p in llm.calls if role == "bold"][-1]
    assert "premier jour de l'équipe audacieuse" in bold_prompt
    assert [r_ for r_, _ in llm.calls].count("chef") == 1                    # deux chefs distincts, un appel chacun
    assert "bold_risk" in [r_ for r_, _ in llm.calls]                         # risque avec le mandat audacieux
    assert env.journal.load_pending("bold")["orders"][0]["ticker"] == "BBB.PA"
    assert "Audacieuse, pour demain : BUY 10 BBB.PA" in r.message

    go("2026-11-17")
    bold, prudent = env.ledgers["bold"].fills(), env.ledgers["agents"].fills()
    assert [(f.ticker, f.qty) for f in bold] == [("BBB.PA", 10)] and [f.ticker for f in prudent] == ["AAA.PA"]
    e = json.loads((root / "journal" / "2026-11-17.json").read_text(encoding="utf-8"))
    assert e["bold"]["executions"][0]["ticker"] == "BBB.PA" and e["bold"]["executions"][0]["filled"]
    assert "BBB.PA" in [p for role, p in llm.calls if role == "bold"][-1]  # il relit son journal et ses positions
    summary = json.loads((root / "docs" / "data" / "summary.json").read_text(encoding="utf-8"))
    assert summary["books"]["bold"]["label"] == "Équipe audacieuse" and summary["books"]["bold"]["series"]


def test_bold_team_can_start_mid_simulation(sim):
    go, root, cfg = sim["go"], sim["root"], sim["cfg"]
    cfg["bold"]["enabled"] = False
    go("2026-11-16")
    env = daily.open_env(cfg, root)
    assert env.ledgers["bold"].start_date() is None
    cfg["bold"]["enabled"] = True
    go("2026-11-17")
    b = env.ledgers["bold"]
    assert b.start_date() == "2026-11-17" and b.state().deposits == env.agents.state().deposits
    assert [p["date"] for p in b.performance_series()] == ["2026-11-17"]     # pas de faux historique avant son départ


def test_domain_stocks_are_added_to_the_screener():
    def row(t, r20):
        return {"ticker": t, "kind": "equity", "close": "10", "ret_20d": r20, "ret_1d": 0, "vol_ratio": 1, "stale": False}
    from sim.models import PortfolioState
    rows = {f"T{i}.PA": row(f"T{i}.PA", 50 - i) for i in range(60)} | {"DEF.PA": row("DEF.PA", -5)}
    cfg = {"screener": {"top_n": 4, "max_rows": 10}, "limits": {"max_position_pct": 40, "max_orders_per_day": 5}}
    st = PortfolioState(cash=D(1000))
    grid = {"tiers": [{"up_to": None, "fixed": 1.0}], "pea_cap_rate": 0.005}
    out = select(rows, cfg, [], st, {}, grid, domains={"DEF.PA": "defense", "ABSENT.PA": "defense"})
    tick = [r["ticker"] for r in out]
    assert "DEF.PA" in tick and "dom-defense" in out[tick.index("DEF.PA")]["lists"]   # gardé malgré un mauvais momentum


def test_bold_chef_reads_its_own_scorecard(sim):
    go, llm = sim["go"], sim["llm"]
    llm.answers["bold"] = lambda p: (chef_with(("BBB.PA", "BUY", 10), source="n2026-11-16")
                                     if "Décision du 2026-11-16" in p else chef_with())
    go("2026-11-16")
    go("2026-11-17")
    prompt = [p for role, p in llm.calls if role == "bold"][-1]
    assert "pas un score à maximiser" in prompt and "- BBB.PA (depuis le 2026-11-17, ouverte)" in prompt


def test_bold_predictions_are_scored_only_once_due(tmp_path):
    class Store:
        def last_close(self, t, d):
            return D(100) if d == "2026-12-01" else D(110)

    journal = Journal(tmp_path)
    pred = {"direction": "up", "move_pct": 5, "horizon_sessions": 3, "probability": 0.6}
    journal.write_day({"date": "2026-12-01", "mode": "trading",
                       "bold": {"chef": {"watch_predictions": [{"ticker": "aaa.pa", "prediction": pred}]}}})
    assert bold_predictions(journal, Store(), "2026-12-03", "ETF") == []          # échéance : 04/12
    [p] = bold_predictions(journal, Store(), "2026-12-04", "ETF")
    assert p["ticker"] == "AAA.PA" and p["hit"] and p["return_pct"] == 10.0
