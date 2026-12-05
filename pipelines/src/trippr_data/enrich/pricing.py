"""What a batch costs. Prices are USD per million tokens at standard (non-batch) rates.

Gemini prices as published in late 2026 (checked 2026-12-05 against third-party summaries of Google's pricing
page, which this session could not open); confirm them on the Gemini pricing page before relying on them for a
large run. Gemini 3.8 Flash is listed at its price from 1 January 2027, after its introductory rate ends.
Batch mode takes 50% off every token. Cached input (Gemini's implicit caching of the shared prompt) is billed
at a tenth of the input rate, and there is no charge for writing it.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

BATCH_DISCOUNT = 0.5
CACHE_WRITE_MULTIPLIER = 1.0
PRICES_CHECKED = "2026-12-05"


@dataclass(frozen=True)
class ModelPrice:
    input: float
    output: float
    cache_read: float


PRICES: dict[str, ModelPrice] = {
    "gemini-3.1-flash-lite": ModelPrice(input=0.25, output=1.50, cache_read=0.025),
    "gemini-3.8-flash": ModelPrice(input=1.50, output=7.50, cache_read=0.15),
}


def price_for(model: str) -> ModelPrice:
    try:
        return PRICES[model]
    except KeyError:
        raise ValueError(
            f"No price on file for model {model!r}; add it to enrich/pricing.py (known: {', '.join(PRICES)})"
        ) from None


def usage_cost(usage: dict[str, Any], model: str) -> float:
    """USD for one batch result's usage, at batch rates. Output includes the model's thinking tokens."""
    p = price_for(model)
    standard = (
        (usage.get("input_tokens") or 0) * p.input
        + (usage.get("output_tokens") or 0) * p.output
        + (usage.get("cache_read_input_tokens") or 0) * p.cache_read
        + (usage.get("cache_creation_input_tokens") or 0) * p.input * CACHE_WRITE_MULTIPLIER
    ) / 1_000_000
    return standard * BATCH_DISCOUNT
