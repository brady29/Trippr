"""A fake Gemini client for the enrichment tests: no network, no key, no spend.

It implements the slice of the SDK the pipeline uses (models.count_tokens, and batches.create and get with inline
requests and responses) with the same attribute shapes, answers each batch request through a `responder`, and
records every call so tests can assert exactly what would have been sent and paid for.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

from gadaboo_data.enrich.evaluate import EvalPlace
from gadaboo_data.enrich.inputs import taxonomy
from gadaboo_data.enrich.prompt import request_text

Responder = Callable[[dict[str, Any]], "str | Exception"]


def place_fields(params: dict[str, Any]) -> dict[str, str]:
    """Parse the labelled lines of the user message back into a dict."""
    content = request_text(params)
    fields: dict[str, str] = {}
    for line in content.splitlines():
        m = re.match(r"^([a-z ()A-Z-]+): (.*)$", line)
        if m:
            fields[m.group(1)] = m.group(2)
    return fields


def default_responder(params: dict[str, Any]) -> str:
    """A plausible, schema-valid, faithful answer built from the prompt."""
    fields = place_fields(params)
    slug = fields["category"].split(" ")[0]
    summary = (
        f"{fields['name']} is a place of type {slug.replace('_', ' ')} in {fields['city'].split(',')[0]}."
    )
    return json.dumps(
        {
            "tags": [slug],
            "summary": summary,
            "duration_min": 60,
            "best_time": "any",
            "indoor": None,
            "price_level": None,
            "good_for": [],
            "display_name": None,
            "is_generic_name": False,
        },
        ensure_ascii=False,
    )


def reference_responder(items: list[EvalPlace]) -> Responder:
    """Answers with each eval place's reference labels, so scoring should be perfect."""
    by_name = {i.place.name: i for i in items}

    def respond(params: dict[str, Any]) -> str:
        fields = place_fields(params)
        item = by_name[fields["name"]]
        return json.dumps(
            {
                "tags": item.ref.tags,
                "summary": f"{item.place.name} in {fields['city'].split(',')[0]}.",
                "duration_min": item.ref.duration_min,
                "best_time": item.ref.best_time,
                "indoor": item.ref.indoor,
                "price_level": None,
                "good_for": [],
                "display_name": item.ref.display,
                "is_generic_name": item.ref.generic,
            },
            ensure_ascii=False,
        )

    return respond


def usage(input_tokens: int = 900, output_tokens: int = 120) -> SimpleNamespace:
    """Gemini's usage block: thinking is counted apart from the answer, both billed as output."""
    return SimpleNamespace(
        prompt_token_count=input_tokens,
        cached_content_token_count=0,
        candidates_token_count=output_tokens - 20,
        thoughts_token_count=20,
    )


class FakeBatches:
    def __init__(self, owner: FakeGemini):
        self.owner = owner
        self.jobs: dict[str, dict[str, Any]] = {}

    def create(self, *, model: str, src: list[dict[str, Any]], config: dict[str, Any]) -> SimpleNamespace:
        owner = self.owner
        assert src, "an empty batch would be rejected by the API"
        assert config.get("display_name"), "every job gets a name to find it in the console"
        for r in src:
            assert set(r) == {"contents", "config", "metadata"}, sorted(r)
            assert re.fullmatch(r"[0-9a-f]{64}", r["metadata"]["key"]), r["metadata"]
            cfg = r["config"]
            assert "temperature" not in cfg and "thinking_budget" not in json.dumps(cfg)
            assert (
                cfg["response_mime_type"] == "application/json"
                and cfg["response_json_schema"]["type"] == "object"
            )
            assert cfg["system_instruction"]
        name = f"batches/fake{len(self.jobs) + 1:03d}"
        self.jobs[name] = {"model": model, "requests": src, "polls": 0}
        owner.created.append(name)
        owner.requests_sent += len(src)
        return SimpleNamespace(name=name, state=SimpleNamespace(value="JOB_STATE_PENDING"))

    def get(self, *, name: str) -> SimpleNamespace:
        job = self.jobs[name]
        job["polls"] += 1
        ended = job["polls"] > self.owner.polls_before_ended
        if not ended:
            return SimpleNamespace(name=name, state=SimpleNamespace(value="JOB_STATE_RUNNING"), dest=None)
        return SimpleNamespace(
            name=name,
            state=SimpleNamespace(value="JOB_STATE_SUCCEEDED"),
            dest=SimpleNamespace(inlined_responses=[self._answer(job["model"], r) for r in job["requests"]]),
        )

    def _answer(self, model: str, request: dict[str, Any]) -> SimpleNamespace:
        params = {"model": model, "contents": request["contents"], "config": request["config"]}
        answer = self.owner.responder(params)
        metadata = request["metadata"]
        if isinstance(answer, Exception):
            return SimpleNamespace(
                metadata=metadata, response=None, error=SimpleNamespace(code=503, message="overloaded")
            )
        cut = answer == "<<max_tokens>>"
        response = SimpleNamespace(
            prompt_feedback=None,
            candidates=[
                SimpleNamespace(
                    finish_reason=SimpleNamespace(value="MAX_TOKENS" if cut else "STOP"),
                    content=SimpleNamespace(
                        parts=[
                            SimpleNamespace(text="thinking", thought=True),
                            SimpleNamespace(text="" if cut else answer, thought=None),
                        ]
                    ),
                )
            ],
            usage_metadata=usage(output_tokens=self.owner.output_tokens),
        )
        return SimpleNamespace(metadata=metadata, response=response, error=None)


class FakeModels:
    def __init__(self, owner: FakeGemini):
        self.owner = owner

    def count_tokens(self, *, model: str, contents: list[dict[str, Any]]) -> SimpleNamespace:
        self.owner.count_calls += 1
        return SimpleNamespace(total_tokens=max(1, len(json.dumps(contents, ensure_ascii=False)) // 4))

    def generate_content(self, **kwargs: Any) -> Any:
        raise AssertionError("the pipeline must use batch mode, never a synchronous call")


class FakeGemini:
    def __init__(
        self,
        responder: Responder = default_responder,
        *,
        polls_before_ended: int = 0,
        output_tokens: int = 120,
    ):
        self.responder = responder
        self.polls_before_ended = polls_before_ended
        self.output_tokens = output_tokens
        self.created: list[str] = []
        self.requests_sent = 0
        self.count_calls = 0
        self.models = FakeModels(self)
        self.batches = FakeBatches(self)


def known_tags() -> set[str]:
    return set(taxonomy())
