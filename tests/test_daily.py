"""Simulation complète de bout en bout avec sources et LLM factices."""
import json
import re
from datetime import datetime
from zoneinfo import ZoneInfo

import pandas as pd
import pytest

from sim import daily
from sim import market_calendar as mc
from sim.data import PriceStore
from sim.llm import LLMError, ask
from sim.models import Instrument
from sim.money import D
from sim.news import NewsItem
from sim.universe import RefEntry
from test_agents_decide import MARKET, NEWS, FakeLLM, chef_with, risk_all

PARIS = ZoneInfo("Europe/Paris")
DAYS = mc.sessions_between("2026-08-03", "2026-12-31")
TICKERS = {"AAA.PA": 10, "BBB.PA": 20, "CCC.PA": 15, "DDD.PA": 30, "EEE.PA": 25, "WPEA.PA": 7}

REPORT = {"verdict": "v", "progression": "prog", "what_worked": ["a"], "what_failed": ["b"], "fees_impact": "f", "process": "p",
          "lessons": ["l"]}
PM = lambda p: {"postmortems": [{"trade_id": "AAA.PA-2026-11-17", "expected": "e", "happened": "h",
                                 "predictable": "p", "lesson": "l",
                                 "playbook_ops": [{"op": "add", "rule_id": "", "text": "Si rebond rapide, alors vendre",
                                                   "scope": "chef", "origin": "x", "reason": "r"}]}]}
RESEARCH = {"summary": "s", "not_found": [], "notes_updates": [{"key": "secteur:Énergie", "text": "n"}],
            "upcoming_events": [{"date": "2026-11-25", "event": "Résultats AAA", "tickers": ["AAA.PA"], "impact": "fort"}],
            "findings": [{"topic": "AAA", "tickers": ["AAA.PA"], "summary": "x", "impact": "positif", "horizon": "1 sem",
                          "confidence": "moyenne", "sources": [{"title": "a", "url": "https://a.example/x", "date": "2026-11-20"}]}]}
PLAN = {"outlook": "semaine porteuse", "monday_plan": "attendre les résultats", "risks": ["taux"], "cash_policy": "25 %",
        "key_events": [{"date": "2026-11-25", "event": "Résultats AAA", "tickers": ["AAA.PA"], "impact": "fort"}],
        "scenarios": [{"event": "Résultats AAA", "date": "2026-11-25", "if": "résultats > attentes", "then": "acheter AAA"}],
        "watchlist": [{"ticker": "AAA.PA", "why": "contrat", "entry_condition": "repli de 3 %"}]}
PROFILE = lambda p: {"profiles": [{"ticker": t, "domain": "Énergie", "short": f"Entreprise {t}", "long": "Elle produit de l'énergie."}
                                  for t in re.findall(r"^### (\S+)", p, re.M)]}
FAKE_INFO = lambda t: {"name": f"{t} SA", "sector": "Energy", "industry": "Oil", "country": "France", "summary": "Energy company."}
REVIEW = {"review": "r", "decisions": [], "playbook_ops": [], "insights": []}
WEEKLY = {"summary": "s", "recurring_errors": [], "biases": [], "playbook_ops": [], "insights": [],
          "obsolete_insights": [], "notes_updates": []}


def at(d, h=18):
    return datetime.fromisoformat(d).replace(hour=h, minute=0, tzinfo=PARIS)


def bars(start):
    closes = [start + 0.02 * i for i in range(len(DAYS))]
    opens = [c - 0.01 for c in closes]
    return pd.DataFrame({"open": opens, "high": [c * 1.01 for c in closes], "low": [o * 0.99 for o in opens],
                         "close": closes, "adj_close": closes, "volume": [300_000] * len(DAYS)}, index=DAYS)


@pytest.fixture
def sim(tmp_path, cfg):
    store = PriceStore(tmp_path / "market.db")
    for t, p in TICKERS.items():
        store.upsert_bars(t, bars(p), "fake")
    store.upsert_dividends("AAA.PA", {"2026-11-18": 0.5})
    universe = {t: RefEntry(t, "FR0000000001", t.split(".")[0], "Euronext Paris", "XPAR", "EUR") for t in TICKERS}

    def refresh(cfg, as_of, held, root):
        inst = {t: Instrument(t, "FR0000000001", "EUR", "equity", store.avg_daily_volume_eur(t, as_of, 20))
                for t in TICKERS if t != "WPEA.PA"}
        inst["WPEA.PA"] = Instrument("WPEA.PA", None, "EUR", "etf")
        return store, universe, inst, []

    def chef(prompt):
        if "Décision du 2026-11-16" in prompt:
            return chef_with(("AAA.PA", "BUY", 20), source="n2026-11-16")
        if "Décision du 2026-11-17" in prompt:
            return chef_with(("AAA.PA", "SELL", 20), source="n2026-11-17")
        return chef_with()

    llm = FakeLLM(market=MARKET, news=NEWS, chef=chef, risk=risk_all(), postmortem=PM, report=REPORT,
                  review=REVIEW, weekly=WEEKLY, research=RESEARCH, plan=PLAN, profile=PROFILE)
    cfg["data"]["market_db"] = "market.db"
    (tmp_path / "data").mkdir()

    def go(d, h=18, **kw):
        news = lambda c, w: ([NewsItem(f"n{d}", "test", "AAA.PA", f"AAA : nouvelle du {d}", "",
                                       f"{d}T10:00:00+00:00", "")], [])
        return daily.run(at(d, h), cfg, tmp_path, llm=llm, refresh=refresh, fetch=news,
                         fetch_hist=lambda c, n, a: [], fetch_profile=FAKE_INFO, **kw)

    return {"go": go, "root": tmp_path, "llm": llm, "cfg": cfg, "store": store}


def test_full_simulation(sim):
    go, root = sim["go"], sim["root"]
    env = daily.open_env(sim["cfg"], root)
    led = env.ledgers

    r = go("2026-11-16")                                            # J1 : démarrage + 1re décision
    assert r.mode == "trading" and "BUY 20 AAA.PA" in r.message
    assert all(l.state().cash == D(1000) for l in led.values())
    assert env.journal.load_pending()["exec_date"] == "2026-11-17"

    assert go("2026-11-16").mode == "skip"                          # idempotent

    r = go("2026-11-17")                                            # J2 : exécution à l'ouverture
    a, low = led["agents"].fills(), led["agents_lowcost"].fills()
    assert [(f.ticker, f.qty) for f in a] == [("AAA.PA", 20)] == [(f.ticker, f.qty) for f in low]
    assert low[0].fees < a[0].fees and low[0].price == a[0].price
    assert a[0].ref_price == D(str(bars(10).at["2026-11-17", "open"]))
    assert led["benchmark"].fills()[0].ticker == "WPEA.PA"
    rnd = led["random"].fills()
    assert len(rnd) == sim["cfg"]["simulation"]["random_picks"] and "WPEA.PA" not in {f.ticker for f in rnd}
    day = env.journal.read_day("2026-11-17")
    assert day["executions"][0]["filled"] and day["executions"][0]["qty"] == 20
    assert "Exécutés : BUY 20 AAA.PA" in r.message

    go("2026-11-18")                                                # J3 : vente à l'ouverture + dividende du jour
    st = led["agents"].state()
    assert "AAA.PA" not in st.positions and st.dividends == D("10.00")   # détenu à la clôture de la veille
    assert env.journal.postmortems()[0]["trade_id"] == "AAA.PA-2026-11-17"
    learn = env.journal.read_day("2026-11-18")["learning"]
    assert learn["postmortems"] == ["AAA.PA-2026-11-17"] and learn["playbook_changes"][0]["rule"] == "R1"
    assert [p["kind"] for p in env.kb.predictions()["items"]][:2] == ["ordre BUY", "ordre SELL"]

    r = go("2026-11-21", h=10)                                      # samedi : recherche approfondie
    sat = env.journal.read_day("2026-11-21", "veille")
    assert r.mode == "veille" and sat["kind"] == "research" and sat["errors"] == [] and not r.warnings
    assert sat["research"]["findings"][0]["sources"][0]["url"].startswith("https://")
    assert sim["llm"].tools["research"] == "WebSearch,WebFetch"      # seul agent avec accès au web
    assert all(t is None for role, t in sim["llm"].tools.items() if role != "research")
    assert any("Calendrier de la semaine du 2026-11-23" in t for t in sat["research_topics"])
    assert env.kb.research()["date"] == "2026-11-21" and "secteur:Énergie" in env.kb.notes()
    assert env.journal.is_complete("2026-11-21", "veille")

    r = go("2026-11-22", h=10)                                      # dimanche : plan de la semaine
    sun = env.journal.read_day("2026-11-22", "veille")
    assert sun["kind"] == "plan" and sun["errors"] == [] and sun["week_plan"]["monday_plan"] == "attendre les résultats"
    assert "recherche web" not in " ".join(sun["errors"]) and "research" not in [c["role"] for c in sun["llm_calls"]]
    assert env.kb.weekplan()["date"] == "2026-11-22"
    assert "si résultats > attentes → acheter AAA" in env.kb.render_agenda("2026-11-22")     # scénario à l'agenda
    plan_prompt = [p for r_, p in sim["llm"].calls if r_ == "plan"][0]
    assert "Recherche web du week-end" in plan_prompt and "secteur:Énergie" in plan_prompt

    go("2026-11-25")                                                # runs manqués du 19 au 24 : rattrapés
    chef_prompt = [p for r_, p in sim["llm"].calls if r_ == "chef"][-1]
    assert "Plan établi le 2026-11-22" in chef_prompt and "à surveiller AAA.PA" in chef_prompt   # le chef relit le plan
    vals = [d for d, _ in led["agents"].daily_values()]
    assert vals == ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-25"]

    r = go("2026-12-15")                                            # veille du bilan : rien de spécial
    assert r.mode == "trading" and r.report is None and "Pour demain" in r.message

    r = go("2026-12-16")                                            # 30e jour : bilan du mois 1, la simulation continue
    assert r.mode == "trading" and r.report == 1 and r.title.startswith("📊 Bilan du mois 1")
    report = json.loads((root / "journal" / "rapport-mois-1.json").read_text(encoding="utf-8"))
    assert report["analysis"]["verdict"] == "v" and report["month"] == 1
    assert report["stats"]["as_of"] == "2026-12-16"
    assert set(report["stats"]["books"]) == set(daily.BOOKS) | {"livret_a"}
    assert (root / "journal" / "rapport-mois-1.md").read_text(encoding="utf-8").startswith("# Bilan du mois 1")
    assert env.journal.load_pending() is not None                   # les ordres du lendemain sont bien préparés
    assert json.loads((root / "journal" / "2026-12-16.json").read_text(encoding="utf-8"))["milestone"] == 1

    r = go("2026-12-17")                                            # pas de nouveau bilan, le mois 2 commence
    assert r.mode == "trading" and r.report is None and not r.title.startswith("📊")
    assert go("2026-12-21").mode == "trading"                       # plus de date de fin
    assert (root / "docs" / "data" / "report.json").exists()

    summary = json.loads((root / "docs" / "data" / "summary.json").read_text(encoding="utf-8"))
    assert set(summary["books"]) == set(daily.BOOKS) | {"livret_a"} and summary["books"]["agents"]["series"]
    orders = json.loads((root / "docs" / "data" / "orders.json").read_text(encoding="utf-8"))
    assert orders["fills"][0]["thesis"] == "thèse AAA.PA"
    assert (root / "docs" / "data" / "report.json").exists()
    profs = json.loads((root / "docs" / "data" / "profiles.json").read_text(encoding="utf-8"))
    assert profs["AAA.PA"]["short"] == "Entreprise AAA.PA" and profs["AAA.PA"]["kind"] == "Action"   # fiche d'une action
    assert profs["WPEA.PA"]["kind"] == "ETF" and "MSCI World" in profs["WPEA.PA"]["long"]            # fiche d'un ETF
    know = json.loads((root / "docs" / "data" / "knowledge.json").read_text(encoding="utf-8"))
    assert know["playbook"][0]["id"] == "R1" and know["calibration"]["n"] >= 2 and know["log"]
    index = json.loads((root / "docs" / "data" / "journal" / "index.json").read_text(encoding="utf-8"))
    assert any(i["milestone"] == 1 for i in index) and any(i["mode"] == "veille" for i in index)


def test_failed_llm_day_is_redone_by_the_catch_up_run(sim):
    """Quota Claude atteint au run de 18h : le rattrapage du même jour refait la décision."""
    go, llm, root = sim["go"], sim["llm"], sim["root"]
    env = daily.open_env(sim["cfg"], root)
    answers = dict(llm.answers)
    llm.answers = {**answers, "market": LLMError("quota"), "news": LLMError("quota"), "chef": LLMError("quota")}

    status = lambda: json.loads((root / "docs" / "data" / "status.json").read_text(encoding="utf-8"))
    r = go("2026-11-16")
    assert r.mode == "trading" and r.warnings and env.journal.load_pending()["orders"] == []
    assert status()["ok"] is False and "quota" in " ".join(status()["warnings"])    # bandeau rouge du dashboard
    agents = lambda: {a["key"]: a["status"] for a in json.loads(
        (root / "docs" / "data" / "agents.json").read_text(encoding="utf-8"))["agents"]}
    assert agents()["chef"] == "error" and agents()["market"] == "error"
    assert env.journal.last_run_at() is None                       # un run en erreur ne compte pas
    assert not env.journal.is_complete("2026-11-16")

    llm.answers = answers                                          # le quota est revenu
    r = go("2026-11-16")                                           # même jour, sans --force
    assert r.mode == "trading" and "BUY 20 AAA.PA" in r.message and not r.warnings
    assert all(l.state().deposits == D(1000) for l in env.ledgers.values())    # pas de second dépôt
    assert env.agents.daily_values() == [("2026-11-16", D(1000))]
    assert env.journal.load_pending()["orders"][0]["qty"] == 20
    assert status()["ok"] is True and status()["warnings"] == []   # le bandeau disparaît
    assert agents()["chef"] == "ok" and agents()["risk"] == "ok" and agents()["ledger"] == "ok"
    assert go("2026-11-16").mode == "skip"                         # maintenant terminé


def test_quota_error_is_not_retried(cfg):
    from sim.llm import QuotaError
    calls = []

    def llm(*a):
        calls.append(1)
        raise QuotaError("quota")
    with pytest.raises(LLMError, match="chef : quota"):
        ask("chef", "P", "S", {}, cfg, llm=llm)
    assert len(calls) == 1


def test_lock_prevents_concurrent_runs(sim):
    (sim["root"] / "data" / "run.lock").write_text("123")
    with pytest.raises(RuntimeError, match="déjà en cours"):
        sim["go"]("2026-11-16")


def test_missed_milestone_day_is_caught_up(sim):
    go, root = sim["go"], sim["root"]
    go("2026-11-16")
    r = go("2026-12-18")                                            # le 16/12 (fin du mois 1) a été manqué
    assert r.report == 1 and (root / "journal" / "rapport-mois-1.json").exists()
    assert go("2026-12-21").report is None                          # rattrapé une seule fois
