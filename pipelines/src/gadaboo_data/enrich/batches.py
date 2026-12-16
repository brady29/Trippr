"""The Gemini batch machinery: a content-hash cache, a resumable state file, submit and collect.

Everything the next run needs is on disk:
- <root>/<kind>.cache.jsonl   one validated answer per request key, appended as results arrive
- <root>/<kind>.state.json    every batch submitted (its keys, estimated and actual cost) and each key's failures

A request key is sha256(kind | model | prompt version | content hash), and it travels with the request as its
metadata, so a result always finds its place, a run never resubmits a key that is cached or already in flight, and changing
the prompt, the model or a place's content re-enriches just what changed.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..layout import read_json, write_json
from ..settings import utc_now
from .estimate import BudgetExceededError
from .pricing import usage_cost

log = logging.getLogger("gadaboo_data.enrich")

MAX_ATTEMPTS = 3  # a key that fails this many times is left out until its content, prompt or model changes
DEFAULT_BATCH_SIZE = 2000
DEFAULT_POLL_SECONDS = 60
DEFAULT_MAX_WAIT_HOURS = 26  # batches finish within 24 hours


def request_key(kind: str, model: str, prompt_version: str, content_hash: str) -> str:
    return hashlib.sha256(f"{kind}|{model}|{prompt_version}|{content_hash}".encode()).hexdigest()


class JsonlCache:
    """Append-only key -> entry store. A torn last line (a crash mid-write) is ignored on load."""

    def __init__(self, path: Path):
        self.path = path
        self.entries: dict[str, dict[str, Any]] = {}
        if path.is_file():
            with open(path, encoding="utf-8") as fh:
                for line in fh:
                    try:
                        entry = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    self.entries[entry["key"]] = entry

    def __contains__(self, key: str) -> bool:
        return key in self.entries

    def __len__(self) -> int:
        return len(self.entries)

    def get(self, key: str) -> dict[str, Any] | None:
        return self.entries.get(key)

    def put(self, entry: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.path, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
        self.entries[entry["key"]] = entry


class BatchState:
    def __init__(self, path: Path):
        self.path = path
        self.data: dict[str, Any] = {"version": 1, "batches": [], "failures": {}}
        if path.is_file():
            self.data = read_json(path)

    def save(self) -> None:
        write_json(self.path, self.data)

    @property
    def batches(self) -> list[dict[str, Any]]:
        return self.data["batches"]

    def in_flight(self) -> list[dict[str, Any]]:
        return [b for b in self.batches if b["status"] == "in_progress"]

    def in_flight_keys(self) -> set[str]:
        return {k for b in self.in_flight() for k in b["keys"]}

    def attempts(self, key: str) -> int:
        return int(self.data["failures"].get(key, {}).get("attempts", 0))

    def exhausted(self, key: str) -> bool:
        return self.attempts(key) >= MAX_ATTEMPTS

    def record_failure(self, key: str, error: str) -> None:
        prior = self.data["failures"].get(key, {})
        self.data["failures"][key] = {
            "attempts": int(prior.get("attempts", 0)) + 1,
            "error": error[:500],
            "at": utc_now().isoformat(),
        }

    def clear_failure(self, key: str) -> None:
        self.data["failures"].pop(key, None)


@dataclass
class CollectSummary:
    batches: int = 0
    succeeded: int = 0
    failed: int = 0
    actual_usd: float = 0.0
    input_tokens: int = 0
    output_tokens: int = 0
    errors: list[str] = field(default_factory=list)

    def add(self, other: CollectSummary) -> None:
        self.batches += other.batches
        self.succeeded += other.succeeded
        self.failed += other.failed
        self.actual_usd += other.actual_usd
        self.input_tokens += other.input_tokens
        self.output_tokens += other.output_tokens
        self.errors += other.errors


# Batch job states after which a job's results are final.
ENDED_STATES = {
    "JOB_STATE_SUCCEEDED",
    "JOB_STATE_PARTIALLY_SUCCEEDED",
    "JOB_STATE_FAILED",
    "JOB_STATE_CANCELLED",
    "JOB_STATE_EXPIRED",
}
REFUSED = {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "MODEL_ARMOR"}


def _state(job: Any) -> str:
    state = getattr(job, "state", None)
    return str(getattr(state, "value", state) or "")


def _usage(meta: Any) -> dict[str, int]:
    """Gemini's usage, in the shape the cache stores: thinking counts as output, cached input separately."""

    def n(name: str) -> int:
        return int(getattr(meta, name, 0) or 0)

    cached = n("cached_content_token_count")
    return {
        "input_tokens": max(n("prompt_token_count") - cached, 0),
        "output_tokens": n("candidates_token_count") + n("thoughts_token_count"),
        "cache_read_input_tokens": cached,
        "cache_creation_input_tokens": 0,
    }


def _answer_text(response: Any) -> str:
    """The answer's text (thought parts left out), or raise ValueError."""
    feedback = getattr(response, "prompt_feedback", None)
    if getattr(feedback, "block_reason", None):
        raise ValueError(f"prompt blocked: {feedback.block_reason}")
    candidates = getattr(response, "candidates", None) or []
    if not candidates:
        raise ValueError("no candidate in the response")
    candidate = candidates[0]
    reason = str(getattr(candidate.finish_reason, "value", candidate.finish_reason) or "")
    if reason == "MAX_TOKENS":
        raise ValueError("model stopped with max_tokens")
    if reason in REFUSED:
        raise ValueError(f"model refused ({reason.lower()})")
    parts = getattr(getattr(candidate, "content", None), "parts", None) or []
    text = "".join(p.text for p in parts if getattr(p, "text", None) and not getattr(p, "thought", False))
    if not text:
        raise ValueError("no text in the response")
    return text


class BatchRunner:
    """Submits requests as batches and folds finished batches into the cache."""

    def __init__(
        self,
        client: Any,
        root: Path,
        *,
        kind: str,
        model: str,
        prompt_version: str,
        parse: Callable[[str], dict[str, Any]],
        sleep: Callable[[float], None] = time.sleep,
    ):
        self.client = client
        self.kind = kind
        self.model = model
        self.prompt_version = prompt_version
        self.parse = parse
        self.sleep = sleep
        self.cache = JsonlCache(root / f"{kind}.cache.jsonl")
        self.state = BatchState(root / f"{kind}.state.json")

    def key_for(self, content_hash: str) -> str:
        return request_key(self.kind, self.model, self.prompt_version, content_hash)

    # ---- collecting ----------------------------------------------------------------------------

    def collect_ready(
        self,
        *,
        wait: bool = False,
        poll_seconds: float = DEFAULT_POLL_SECONDS,
        max_wait_hours: float = DEFAULT_MAX_WAIT_HOURS,
    ) -> CollectSummary:
        """Collect every in-flight batch that has ended. With wait=True, poll until all have."""
        total = CollectSummary()
        waited = 0.0
        while True:
            for entry in self.state.in_flight():
                job = self.client.batches.get(name=entry["batch_id"])
                if _state(job) in ENDED_STATES:
                    total.add(self._collect(entry, job))
            remaining = self.state.in_flight()
            if not remaining or not wait:
                return total
            if waited >= max_wait_hours * 3600:
                log.warning("gave up waiting for %d batch(es); rerun to resume", len(remaining))
                return total
            log.info(
                "waiting on %d batch(es): %s", len(remaining), ", ".join(b["batch_id"] for b in remaining)
            )
            self.sleep(poll_seconds)
            waited += poll_seconds

    def _collect(self, entry: dict[str, Any], job: Any) -> CollectSummary:
        summary = CollectSummary(batches=1)
        seen: set[str] = set()
        dest = getattr(job, "dest", None)
        responses = list(getattr(dest, "inlined_responses", None) or [])
        if not responses and _state(job) != "JOB_STATE_SUCCEEDED":
            log.warning("batch %s ended as %s with no results", entry["batch_id"], _state(job))
        keys = entry["keys"]
        for i, item in enumerate(responses):
            # Each request carries its key; results also come back in request order.
            key = (getattr(item, "metadata", None) or {}).get("key") or (keys[i] if i < len(keys) else None)
            if key is None or key in seen:
                continue
            seen.add(key)
            try:
                error = getattr(item, "error", None)
                if error is not None or getattr(item, "response", None) is None:
                    detail = getattr(error, "message", None) or getattr(error, "code", None) or "no response"
                    raise ValueError(f"batch result errored: {detail}")
                response = item.response
                usage = _usage(getattr(response, "usage_metadata", None))
                summary.input_tokens += usage["input_tokens"] + usage["cache_read_input_tokens"]
                summary.output_tokens += usage["output_tokens"]
                summary.actual_usd += usage_cost(usage, self.model)
                value = self.parse(_answer_text(response))
            except ValueError as err:
                self.state.record_failure(key, str(err))
                summary.failed += 1
                summary.errors.append(f"{key[:12]}: {str(err).splitlines()[0][:200]}")
                continue
            self.cache.put(
                {
                    "key": key,
                    "kind": self.kind,
                    "model": self.model,
                    "prompt_version": self.prompt_version,
                    "batch_id": entry["batch_id"],
                    "enriched_at": utc_now().isoformat(),
                    "usage": usage,
                    "value": value,
                }
            )
            self.state.clear_failure(key)
            summary.succeeded += 1
        for key in set(entry["keys"]) - seen:
            self.state.record_failure(
                key, f"no result returned for this request (job {_state(job) or 'unknown'})"
            )
            summary.failed += 1
        entry["status"] = "collected"
        entry["collected_at"] = utc_now().isoformat()
        entry["actual_usd"] = round(summary.actual_usd, 6)
        entry["counts"] = {"succeeded": summary.succeeded, "failed": summary.failed}
        self.state.save()
        log.info(
            "batch %s: %d ok, %d failed, $%.4f",
            entry["batch_id"],
            summary.succeeded,
            summary.failed,
            summary.actual_usd,
        )
        return summary

    # ---- submitting ----------------------------------------------------------------------------

    def todo(self, keys: list[str]) -> list[str]:
        """Keys that still need a request: not cached, not in flight, not out of attempts."""
        in_flight = self.state.in_flight_keys()
        return [
            k
            for k in dict.fromkeys(keys)
            if k not in self.cache and k not in in_flight and not self.state.exhausted(k)
        ]

    def submit(
        self,
        requests: dict[str, dict[str, Any]],
        *,
        usd_per_request: float,
        budget_usd: float,
        batch_size: int = DEFAULT_BATCH_SIZE,
    ) -> list[str]:
        """Create one batch per chunk of requests (key -> create params), recording each as soon as it exists.

        The budget is re-checked before every chunk against what this call has already submitted, so a
        bad estimate stops the run part-way instead of after everything is spent.
        """
        keys = list(requests)
        submitted: list[str] = []
        spent = 0.0
        for start in range(0, len(keys), batch_size):
            chunk = keys[start : start + batch_size]
            chunk_usd = usd_per_request * len(chunk)
            if spent + chunk_usd > budget_usd + 1e-9:
                raise BudgetExceededError(
                    f"Submitting {len(chunk)} more requests (~${chunk_usd:,.2f}) would pass the ${budget_usd:,.2f} cap "
                    f"after ${spent:,.2f} already submitted in this run. Stopped; rerun resumes the rest."
                )
            job = self.client.batches.create(
                model=self.model,
                src=[
                    {
                        "contents": requests[k]["contents"],
                        "config": requests[k]["config"],
                        "metadata": {"key": k},
                    }
                    for k in chunk
                ],
                config={
                    "display_name": f"gadaboo-{self.kind}-{utc_now():%Y%m%d%H%M%S}-{len(self.state.batches) + 1}"
                },
            )
            self.state.batches.append(
                {
                    "batch_id": job.name,
                    "kind": self.kind,
                    "model": self.model,
                    "prompt_version": self.prompt_version,
                    "submitted_at": utc_now().isoformat(),
                    "n": len(chunk),
                    "keys": chunk,
                    "est_usd": round(chunk_usd, 6),
                    "status": "in_progress",
                    "actual_usd": None,
                }
            )
            self.state.save()
            spent += chunk_usd
            submitted.append(job.name)
            log.info("submitted batch %s: %d requests, ~$%.2f", job.name, len(chunk), chunk_usd)
        return submitted

    def status(self) -> list[dict[str, Any]]:
        return [{k: v for k, v in b.items() if k != "keys"} for b in self.state.batches]
