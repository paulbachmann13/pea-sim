"""Régénère les fichiers du dashboard (docs/data) depuis le grand livre, sans lancer de run, puis les synchronise.

  python -m sim.rebuild

Utile après un changement de format des exports ou une correction de données.
"""
from .config import ROOT, load_config
from .daily import open_env
from .export import export_agents, export_dashboard, export_usage
from .refresh import refresh_market_data
from .remote_settings import apply_remote_settings
from .supabase_sync import sync_docs


def main():
    cfg = load_config()
    apply_remote_settings(cfg, ROOT)                  # mode de budget choisi dans la PWA (sinon l'export dirait « normal »)
    env = open_env(cfg, ROOT)
    as_of = env.agents.last_snapshot_date()
    if not as_of:
        raise SystemExit("La simulation n'a pas encore démarré.")
    store, universe, _, _ = refresh_market_data(cfg, as_of, set(), root=ROOT)
    export_dashboard(cfg, ROOT, env.ledgers, env.journal, store, as_of, universe)
    export_agents(cfg, ROOT, [])
    export_usage(cfg, ROOT)
    print("documents envoyés :", sync_docs(cfg, ROOT / "docs" / "data", ROOT / "data" / "supabase_sync.json"))


if __name__ == "__main__":
    main()
