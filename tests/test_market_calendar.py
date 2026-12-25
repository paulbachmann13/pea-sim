from sim import market_calendar as mc


def test_milan_holiday_is_not_a_missing_quote():
    assert mc.exchange_closed("CY4.MI", "2026-12-24") and mc.exchange_closed("SPM.MI", "2026-12-31")
    assert not mc.exchange_closed("CY4.MI", "2026-12-28") and not mc.exchange_closed("SAF.PA", "2026-12-24")
