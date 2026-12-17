"""Offline regression tests for the account replay and minute archive."""

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "apps/chanlun-web/tools"))
import holding_audit as audit
import holding_cases as cases


class AuditTest(unittest.TestCase):
    def test_scale_with_partial_and_add(self):
        session = dict(
            capital=1000,
            startTs=1,
            endCapital=1060,
            curve=[dict(step=i, eq=v) for i, v in enumerate([1000, 1100, 1060])],
            research=dict(
                bars=[[1, 100, 100, 100, 100], [2, 100, 110, 100, 110], [3, 110, 110, 106, 106]],
                events=[
                    dict(
                        action="open",
                        step=0,
                        positionId=1,
                        barTime=1,
                        price=100,
                        capital=500,
                        leverage=2,
                        initialStop=95,
                    ),
                    dict(action="exit", step=1, positionId=1, barTime=2, fraction=0.5, pnl=50),
                    dict(action="add", step=1, positionId=1, barTime=2, price=110, capital=55, leverage=10),
                    dict(action="exit", step=2, positionId=1, barTime=3, fraction=1, pnl=10),
                ],
            ),
            trades=[dict(pid=1, side="多", r0=50), dict(pid=1, exit_reason="手动平仓")],
        )
        paths, equity, error = audit.replay(session)
        self.assertEqual(equity, [1000, 1100, 1060])
        self.assertEqual(error, 0)
        self.assertEqual(audit.scaled_curve(paths, 1000, 0.02), [1000, 1040, 1024])
        session["curve"][1]["eq"] += 50
        with self.assertRaises(ValueError):
            audit.replay(session)

    def test_sizing_does_not_use_unavailable_profits_or_enlarge(self):
        a = dict(pid=1, first=0, last=2, risk=50, path=[0, 50, 100])
        b = dict(pid=2, first=1, last=2, risk=10, path=[0, 0, -10])
        self.assertEqual(audit.scaled_curve([a, b], 1000, 0.02), [1000, 1020, 1030])
        self.assertEqual(audit.scaled_curve([a, b], 1000, 0.02, True), [1000, 1020, 1039.6])

    def test_missing_or_invalid_minutes_are_not_substituted(self):
        with patch.object(cases, "daily", return_value=[]) as mock:
            with self.assertRaises(ValueError):
                cases.candles("../../X", 1600000000, 1600000300)
            mock.assert_not_called()
            with self.assertRaisesRegex(ValueError, "缺口"):
                cases.candles("XYZUSDT", 1600000000, 1600000300)


if __name__ == "__main__":
    unittest.main()
