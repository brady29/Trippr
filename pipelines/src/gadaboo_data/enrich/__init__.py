"""LLM enrichment (PR 4): tags, a one-line summary, duration and best time for each curated place.

Gemini batch mode (half price), structured output, results cached by content hash, a hard
cost guard and resumable batches. See docs/data-platform-spec.md, "Feature 3: LLM enrichment".
"""
