"""The Gemini client. The key comes from GEMINI_API_KEY in the environment, never from a file.

Enrichment uses Gemini's batch mode with inline requests, which is half price and keeps each request's key with
its answer. Inline batches are a Gemini Developer API feature (Vertex AI batches read from Cloud Storage), so this
offline job uses an API key, created in Google AI Studio for the project the bill should go to.
"""

from __future__ import annotations

import os
from typing import Any


class MissingApiKeyError(Exception):
    """GEMINI_API_KEY is not set."""


def make_client() -> Any:
    key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not key:
        raise MissingApiKeyError(
            "GEMINI_API_KEY is not set. Export it (it is read from the environment only), or use "
            "--dry-run --offline to estimate the cost without calling the API."
        )
    from google import genai

    return genai.Client(api_key=key)
