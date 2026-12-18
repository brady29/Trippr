"""Enrichment settings (environment). Where its files live is in layout.py."""

from __future__ import annotations

import os

DEFAULT_MODEL = "gemini-3.1-flash-lite"
DEFAULT_BUDGET_USD = 25.0
DEFAULT_EFFORT = "low"

# Model aliases accepted on the command line.
MODEL_ALIASES = {"flash-lite": "gemini-3.1-flash-lite", "flash": "gemini-3.8-flash"}


def resolve_model(name: str) -> str:
    return MODEL_ALIASES.get(name.strip().lower(), name.strip())


def budget_usd() -> float:
    """ENRICH_BUDGET_USD (default 25: the cap for the first full run): the most one enrich run may be estimated to cost."""
    raw = (os.environ.get("ENRICH_BUDGET_USD") or "").strip()
    return float(raw) if raw else DEFAULT_BUDGET_USD


def default_model() -> str:
    return resolve_model(os.environ.get("ENRICH_MODEL") or DEFAULT_MODEL)
