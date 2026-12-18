"""The one polite HTTP client, against a fake transport and a fake clock (no network, no waiting)."""

from __future__ import annotations

import gzip
import io
import urllib.error
import urllib.request
from collections.abc import Callable

import pytest

from gadaboo_data.extract.http import MAX_WAIT_S, USER_AGENT, HttpError, PoliteClient, RobotsDisallowedError


class Response(io.BytesIO):
    def __init__(self, body: bytes = b"ok", headers: dict[str, str] | None = None) -> None:
        super().__init__(body)
        self.headers = headers or {}


def status(code: int, headers: dict[str, str] | None = None) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("https://example.test/", code, "nope", headers or {}, None)  # type: ignore[arg-type]


class Net:
    """A scripted server and the clock it shares with the client. `routes` maps a URL to a response, an
    exception, a list of those (served in turn; the last one repeats) or a callable taking the request."""

    def __init__(self, routes: dict[str, object] | None = None, *, took: float = 0.0) -> None:
        self.routes = routes or {}
        self.took = took  # how long each request takes
        self.now = 0.0
        self.slept: list[float] = []
        self.seen: list[urllib.request.Request] = []
        self.at: list[float] = []

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds

    def transport(self, request: urllib.request.Request, timeout: float):
        self.seen.append(request)
        self.at.append(self.now)
        self.now += self.took
        answer = self.routes.get(request.full_url, status(404))
        if isinstance(answer, list):
            answer = answer.pop(0) if len(answer) > 1 else answer[0]
        if isinstance(answer, Callable):  # type: ignore[arg-type]
            answer = answer(request)
        if isinstance(answer, Exception):
            raise answer
        return Response(answer) if isinstance(answer, bytes) else answer

    def client(self, **kw) -> PoliteClient:
        kw.setdefault("check_robots", False)
        return PoliteClient(transport=self.transport, sleep=self.sleep, clock=lambda: self.now, **kw)

    def urls(self) -> list[str]:
        return [r.full_url for r in self.seen]


A = "https://example.test/a"
ROBOTS = "https://example.test/robots.txt"


def test_every_request_identifies_the_project():
    net = Net({A: b"ok", ROBOTS: b"User-agent: *\nAllow: /\n"})
    client = net.client(check_robots=True)
    assert client.get_bytes(A) == b"ok" and client.post_form(A, {"q": "1"}) == b"ok"
    assert [r.get_header("User-agent") for r in net.seen] == [USER_AGENT] * 3  # robots.txt, GET, POST
    assert "github.com/brady29/gadaboo" in USER_AGENT
    assert client.requests == 3
    get, post = net.seen[1], net.seen[2]
    assert get.get_method() == "GET" and get.get_header("Accept") == "*/*"
    assert get.get_header("Accept-encoding") == "gzip"
    assert (
        post.get_method() == "POST"
        and post.data == b"q=1"
        and post.get_header("Accept") == "application/json"
    )


def test_requests_are_spaced_by_the_minimum_interval():
    net = Net({A: b"ok"})
    client = net.client(min_interval=2.0)
    for _ in range(3):
        client.get_bytes(A)
    assert net.at == [0.0, 2.0, 4.0] and net.slept == [2.0, 2.0]


def test_a_slow_answer_is_followed_by_a_pause_as_long_as_it_took():
    net = Net({A: b"ok"}, took=7.0)
    client = net.client(min_interval=2.0)
    client.request(A)
    client.request(A)
    assert net.slept == [7.0]  # not 2: the server took 7 seconds to answer
    assert net.at == [0.0, 14.0]


def test_busy_answers_are_retried_with_growing_waits_then_given_up():
    net = Net({A: [status(503), status(502), b"fine"]})
    client = net.client(min_interval=0.0, backoff=5.0)
    assert client.get_bytes(A) == b"fine"
    assert net.slept == [5.0, 15.0]  # backoff x 3^n
    down = Net({A: status(503)})
    client = down.client(min_interval=0.0, backoff=5.0, attempts=3)
    with pytest.raises(HttpError, match="failed after 3 attempts"):
        client.get_bytes(A)
    assert len(down.seen) == 3 and down.slept == [5.0, 15.0]  # no sleep before giving up
    assert down.client(attempts=4).attempts == 4
    one = Net({A: status(503)})
    with pytest.raises(HttpError, match="failed after 1 attempts"):
        one.client().request(A, attempts=1)  # a per-call override (the Overpass status page)
    assert len(one.seen) == 1


def test_retry_after_is_honoured_and_waits_are_capped():
    net = Net({A: [status(429, {"Retry-After": "40"}), status(429, {"Retry-After": "soon"}), b"ok"]})
    client = net.client(min_interval=0.0, backoff=5.0)
    assert client.get_bytes(A) == b"ok"
    assert net.slept == [40.0, 15.0]  # the server's number when it is longer; an unreadable one is ignored
    net = Net({A: [status(429, {"Retry-After": "86400"}), status(503), status(503), b"ok"]})
    client = net.client(min_interval=0.0, backoff=200.0)
    assert client.get_bytes(A) == b"ok"
    assert net.slept == [MAX_WAIT_S, MAX_WAIT_S, MAX_WAIT_S]


def test_network_errors_are_retried_and_other_statuses_are_not():
    net = Net({A: [urllib.error.URLError("reset"), TimeoutError(), b"ok"]})
    assert net.client(min_interval=0.0, backoff=1.0).get_text(A) == "ok"
    assert len(net.seen) == 3
    gone = Net({A: status(404)})
    with pytest.raises(HttpError, match="HTTP 404"):
        gone.client().get_bytes(A)
    assert len(gone.seen) == 1


def test_gzipped_answers_are_decoded():
    net = Net({A: Response(gzip.compress(b"hello"), {"Content-Encoding": "gzip"})})
    assert net.client().request(A) == b"hello"


def test_robots_txt_is_read_once_and_obeyed():
    private = "https://example.test/private/x"
    net = Net({ROBOTS: b"User-agent: *\nDisallow: /private/\n", A: b"ok", private: b"secret"})
    client = net.client(check_robots=True, min_interval=1.0)
    assert client.get_bytes(A) == b"ok" and client.get_bytes(A) == b"ok"
    with pytest.raises(RobotsDisallowedError):
        client.get_bytes(private)
    with pytest.raises(RobotsDisallowedError):
        client.download(private, None)  # type: ignore[arg-type]
    assert net.urls() == [ROBOTS, A, A]  # robots.txt once; the disallowed page never
    assert net.at == [0.0, 1.0, 2.0]  # the robots.txt request is paced like any other
    assert net.client(check_robots=False).get_bytes(private) == b"secret"  # a documented API endpoint


def test_a_missing_robots_txt_allows_and_an_unreachable_one_forbids():
    assert Net({A: b"ok"}).client(check_robots=True).get_bytes(A) == b"ok"  # 404: no restrictions
    for failure in (status(503), urllib.error.URLError("down")):
        net = Net({A: b"ok", ROBOTS: failure})
        with pytest.raises(RobotsDisallowedError):
            net.client(check_robots=True).get_bytes(A)


def test_non_ascii_paths_are_encoded():
    net = Net({"https://example.test/kant%C5%8D/x.gz": b"ok"})
    assert net.client().get_bytes("https://example.test/kantō/x.gz") == b"ok"


def test_download_streams_checks_the_size_and_leaves_no_partial_file(tmp_path):
    whole, short = "https://example.test/whole", "https://example.test/short"
    net = Net(
        {
            whole: lambda _r: Response(b"hello", {"Content-Length": "5"}),
            short: lambda _r: Response(b"x" * 10, {"Content-Length": "100"}),
        },
        took=30.0,
    )
    client = net.client(min_interval=2.0, backoff=1.0, attempts=2)
    size, sha = client.download(whole, tmp_path / "d" / "whole.bin")
    assert size == 5 and len(sha) == 64 and (tmp_path / "d" / "whole.bin").read_bytes() == b"hello"
    assert net.seen[0].get_header("Accept-encoding") is None  # stored as received
    with pytest.raises(HttpError, match="expected 100"):
        client.download(short, tmp_path / "short.bin")
    assert not list(tmp_path.glob("short.bin*"))
    assert net.slept[0] == 2.0  # after a download: the minimum interval, not the 30 seconds it took


def test_the_default_transport_is_urllib(monkeypatch):
    seen = []

    def fake_urlopen(request, timeout):
        seen.append((request.full_url, timeout))
        return Response(b"ok")

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    client = PoliteClient(check_robots=False, timeout=9.0, sleep=lambda s: None)
    assert client.request(A) == b"ok" and seen == [(A, 9.0)]
