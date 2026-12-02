"""Unit tests for the provider-independent helpers in ``calc``."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from custom_components.ai_sub.calc import (
    api_param,
    build_daily_series,
    chart_window,
    day_boundaries,
    days_since,
    days_until,
    empty_daily_series,
    number,
    pace_status,
    parse_timestamp,
    percent,
    tzinfo,
)


def test_number_rejects_non_numbers() -> None:
    assert number("12.5") == 12.5
    assert number(3) == 3.0
    assert number(True) is None
    assert number("abc") is None
    assert number(None) is None
    assert number(-1) is None
    assert number(-1, allow_negative=True) == -1.0
    assert number(float("inf")) is None


def test_parse_timestamp_handles_iso_and_epoch() -> None:
    expected = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
    assert parse_timestamp("2026-01-02T03:04:05Z") == expected
    assert parse_timestamp("2026-01-02T03:04:05") == expected
    assert parse_timestamp(1_767_323_045_000) == expected
    assert parse_timestamp("not a date") is None
    assert parse_timestamp(None) is None


def test_api_param_preserves_raw_strings() -> None:
    assert api_param("2026-01-02T03:04:05+00:00") == "2026-01-02T03:04:05+00:00"
    parsed = api_param(datetime(2026, 1, 2, 3, 4, 5, 123000, tzinfo=UTC))
    assert parsed == "2026-01-02T03:04:05.123Z"


def test_percent_and_pace() -> None:
    assert percent(25, 100) == 25.0
    assert percent(200, 100) == 100.0
    assert percent(5, 0) is None
    assert pace_status(5, 10) == "under"
    assert pace_status(10, 10) == "on"
    assert pace_status(15, 10) == "over"
    assert pace_status(1, 0) == "over"
    assert pace_status(None, 10) is None


def test_days_helpers() -> None:
    now = datetime(2026, 1, 10, tzinfo=UTC)
    assert days_until(now, now + timedelta(days=2)) == 2.0
    assert days_until(now, now - timedelta(days=2)) == 0.0
    assert days_until(now, None) is None
    assert days_since(now - timedelta(days=1), now) == 1.0
    assert days_since(None, now) is None


def test_tzinfo_falls_back_to_utc() -> None:
    assert tzinfo("Europe/Rome").key == "Europe/Rome"
    assert tzinfo("Not/AZone") is UTC
    assert tzinfo(None) is UTC


def test_day_boundaries_start_at_period_and_end_at_local_midnight() -> None:
    start = datetime(2026, 1, 10, 15, 0, tzinfo=UTC)
    now = datetime(2026, 1, 13, 10, 0, tzinfo=UTC)
    boundaries = day_boundaries(start, now, "Europe/Rome")
    assert boundaries[0] == start
    assert len(boundaries) == 4
    # Local midnight in Rome is 23:00 UTC the previous day.
    assert boundaries[-1] == datetime(2026, 1, 12, 23, 0, tzinfo=UTC)
    assert day_boundaries(None, now, "UTC") == []


def test_day_boundaries_are_capped() -> None:
    start = datetime(2025, 1, 1, tzinfo=UTC)
    now = datetime(2026, 1, 1, tzinfo=UTC)
    assert len(day_boundaries(start, now, "UTC", max_days=5)) == 6


def test_build_daily_series_differences_cumulative_totals() -> None:
    start = datetime(2026, 1, 10, 0, 0, tzinfo=UTC)
    boundaries = [start, start + timedelta(days=1), start + timedelta(days=2)]
    now = start + timedelta(days=2, hours=12)
    series = build_daily_series(
        boundaries,
        [10.0, 7.0, 3.0],
        10.0,
        "UTC",
        max_usd=80.0,
        period_end=start + timedelta(days=4),
        now=now,
    )
    assert series["source"] == "api"
    assert [day["usd"] for day in series["days"]] == [3.0, 4.0, 3.0]
    assert series["today"] == 3.0
    assert series["cumulative"][-1]["usd"] == 10.0
    assert series["pace_per_day_usd"] == 20.0
    assert series["pace"][-1]["usd"] == 80.0


def test_build_daily_series_reconciles_to_used_total() -> None:
    start = datetime(2026, 1, 10, tzinfo=UTC)
    boundaries = [start, start + timedelta(days=1)]
    series = build_daily_series(
        boundaries, [8.0, 2.0], 12.0, "UTC", now=start + timedelta(days=1)
    )
    assert [day["usd"] for day in series["days"]] == [6.0, 6.0]
    assert series["cumulative"][-1]["usd"] == 12.0


def test_chart_window_is_anchored_to_the_renewal_date() -> None:
    """The axis ends at the renewal, never at a calendar month boundary."""
    renewal = datetime(2026, 1, 15, 18, 0, tzinfo=UTC)
    # A monthly period that starts on the 15th still uses its own start.
    assert chart_window(datetime(2025, 12, 16, 18, 0, tzinfo=UTC), renewal) == (
        datetime(2025, 12, 16, 18, 0, tzinfo=UTC),
        renewal,
    )
    # A 31-day month keeps all 31 days instead of clipping the first one.
    assert chart_window(datetime(2025, 12, 15, 18, 0, tzinfo=UTC), renewal) == (
        datetime(2025, 12, 15, 18, 0, tzinfo=UTC),
        renewal,
    )
    # No start, or a non-monthly one: 30 days before the renewal.
    assert chart_window(None, renewal) == (
        datetime(2025, 12, 16, 18, 0, tzinfo=UTC),
        renewal,
    )
    yearly = chart_window(datetime(2025, 1, 15, tzinfo=UTC), renewal)
    assert yearly is not None
    assert yearly[0] == datetime(2025, 12, 16, 18, 0, tzinfo=UTC)
    # Garbage in, a sane window out.
    assert chart_window(renewal, renewal) is not None
    assert chart_window(None, None) is None


def test_daily_series_carries_the_chart_window() -> None:
    """A series always exposes the window a chart should draw."""
    start = datetime(2026, 1, 10, 0, 0, tzinfo=UTC)
    boundaries = [start, start + timedelta(days=1), start + timedelta(days=2)]
    series = build_daily_series(
        boundaries,
        [10.0, 7.0, 3.0],
        10.0,
        "UTC",
        max_usd=80.0,
        period_end=start + timedelta(days=4),
        now=start + timedelta(days=2, hours=12),
    )
    assert series["window_start"] == start.isoformat()
    assert series["window_end"] == (start + timedelta(days=4)).isoformat()
    assert series["pace"][0] == {"date": "2026-01-10", "usd": 0.0}
    assert series["pace"][-1] == {"date": "2026-01-14", "usd": 80.0}


def test_daily_series_slices_a_long_period_for_the_chart() -> None:
    """A yearly plan is charted as its last 30 days, part-way along the line."""
    start = datetime(2026, 1, 1, tzinfo=UTC)
    end = datetime(2027, 1, 1, tzinfo=UTC)
    boundaries = [start, start + timedelta(days=1)]
    series = build_daily_series(
        boundaries, [10.0, 4.0], 10.0, "UTC", max_usd=1200.0, period_end=end
    )
    window_start = end - timedelta(days=30)
    assert series["window_start"] == window_start.isoformat()
    assert series["window_end"] == end.isoformat()
    # The budget line starts 335/365 of the way up, not at zero.
    assert series["pace"][0]["usd"] == round(1200.0 * 335 / 365, 4)
    assert series["pace"][-1]["usd"] == 1200.0


def test_daily_series_after_a_renewal_keeps_a_full_budget_line() -> None:
    """Regression: a fresh period must not flatten the budget into the axis."""
    renewal = datetime(2026, 12, 1, 18, 21, 12, tzinfo=UTC)
    period_end = datetime(2027, 1, 1, 18, 21, 12, tzinfo=UTC)
    boundaries = [renewal, datetime(2026, 12, 1, 23, 0, tzinfo=UTC)]
    series = build_daily_series(
        boundaries,
        [1.1719, 0.9551],
        1.1719,
        "Europe/Rome",
        max_usd=70.0,
        period_end=period_end,
        now=datetime(2026, 12, 2, 18, 20, tzinfo=UTC),
    )
    assert series["source"] == "api"
    assert series["window_start"] == renewal.isoformat()
    assert series["window_end"] == period_end.isoformat()
    assert series["pace"] == [
        {"date": "2026-12-01", "usd": 0.0},
        {"date": "2027-01-01", "usd": 70.0},
    ]
    assert [day["date"] for day in series["days"]] == [
        "2026-12-01",
        "2026-12-02",
    ]
    assert series["cumulative"][-1]["usd"] == 1.1719


def test_empty_series_still_knows_the_window() -> None:
    period_end = datetime(2027, 1, 1, 18, 0, tzinfo=UTC)
    series = empty_daily_series("UTC", 70.0, period_end)
    assert series["days"] == []
    assert series["window_end"] == period_end.isoformat()
    assert series["window_start"] == (period_end - timedelta(days=30)).isoformat()


def test_build_daily_series_is_unavailable_without_totals() -> None:
    series = build_daily_series([], [], 5.0)
    assert series["source"] == "unavailable"
    assert series["days"] == []
    assert empty_daily_series()["today"] is None
