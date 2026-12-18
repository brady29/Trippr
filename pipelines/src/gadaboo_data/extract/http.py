"""The one polite HTTP client every extractor uses (public APIs, dumps and data files; no scraping, no
parallelism).

- Identifies the project in the User-Agent (Wikimedia and OpenStreetMap ask for this).
- One request at a time. After a response it waits at least `min_interval` seconds, and at least as long as
  that response took, so a server that is answering slowly is asked less often. After a file download it
  waits `min_interval` (a long download says the file is big, not that the server is busy).
- Retries 429, 500, 502, 503 and 504 and network errors, waiting `backoff` x 3^n seconds (and at least
  Retry-After), never more than MAX_WAIT_S; gives up after `attempts` tries.
- robots.txt of the host is read once and obeyed, unless the client is made with `check_robots=False`. That
  is for documented API endpoints (Overpass, the Wikidata Query Service, the MediaWiki API): robots.txt is
  written for crawlers of pages, and those hosts disallow their API paths in it while inviting identified
  programs to call them.
- In-memory requests send Accept-Encoding: gzip and decode the answer. Downloads stream to a temporary file,
  are stored as received, and are checked against Content-Length before they replace the target.

Only the standard library is used. `transport` replaces urllib's urlopen in tests.
"""

from __future__ import annotations

import gzip
import hashlib
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from collections.abc import Callable
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

USER_AGENT = "GadabooDataPipeline/0.2 (https://github.com/brady29/gadaboo; open-data place catalogue)"
RETRY_STATUS = {429, 500, 502, 503, 504}
BACKOFF_FACTOR = 3.0
MAX_WAIT_S = 300.0
CHUNK = 1 << 20

Transport = Callable[..., Any]  # (request, timeout=seconds) -> a response, like urllib.request.urlopen


class HttpError(RuntimeError):
    pass


class RobotsDisallowedError(HttpError):
    pass


def quote_url(url: str) -> str:
    """Percent-encode non-ASCII characters in the path (Inside Airbnb has regions like "kantō")."""
    parts = urllib.parse.urlsplit(url)
    path = urllib.parse.quote(parts.path, safe="/%:@+,;=-._~!$&'()*")
    query = urllib.parse.quote(parts.query, safe="=&%+:,;/-._~")
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, path, query, parts.fragment))


class PoliteClient:
    def __init__(
        self,
        *,
        user_agent: str = USER_AGENT,
        min_interval: float = 2.0,
        timeout: float = 120.0,
        attempts: int = 5,
        backoff: float = 5.0,
        check_robots: bool = True,
        transport: Transport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.user_agent = user_agent
        self.min_interval = min_interval
        self.timeout = timeout
        self.attempts = attempts
        self.backoff = backoff
        self.check_robots = check_robots
        self._transport = transport
        self._sleep = sleep
        self._clock = clock
        self._next_allowed = 0.0
        self._robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}
        self.requests = 0

    # -- pacing and robots ---------------------------------------------------------------------------

    def _wait(self) -> None:
        delay = self._next_allowed - self._clock()
        if delay > 0:
            self._sleep(delay)

    def _open(self, url: str, *, body: bytes | None = None, headers: dict[str, str] | None = None) -> Any:
        request = urllib.request.Request(
            quote_url(url), data=body, headers={"User-Agent": self.user_agent, **(headers or {})}
        )
        self.requests += 1
        # Looked up at call time, so a test can also replace urllib.request.urlopen itself.
        return (self._transport or urllib.request.urlopen)(request, timeout=self.timeout)

    def robots_allows(self, url: str) -> bool:
        parts = urllib.parse.urlsplit(url)
        origin = f"{parts.scheme}://{parts.netloc}"
        if origin not in self._robots:
            parser: urllib.robotparser.RobotFileParser | None = urllib.robotparser.RobotFileParser()
            self._wait()
            try:
                with self._open(origin + "/robots.txt", headers={"Accept": "text/plain"}) as resp:
                    parser.parse(resp.read().decode("utf-8", "replace").splitlines())  # type: ignore[union-attr]
            except urllib.error.HTTPError as err:
                # No robots.txt (404 and friends) means no restrictions; a 401/403 is treated the same way
                # by the robots.txt standard (RFC 9309: unavailable = allowed, unreachable = disallowed).
                parser = None if err.code < 500 else _disallow_all()
            except (urllib.error.URLError, TimeoutError, OSError):
                parser = _disallow_all()
            self._next_allowed = self._clock() + self.min_interval
            self._robots[origin] = parser
        parser = self._robots[origin]
        return True if parser is None else parser.can_fetch(self.user_agent, url)

    def _guard(self, url: str) -> None:
        if self.check_robots and not self.robots_allows(url):
            raise RobotsDisallowedError(f"robots.txt disallows {url} for {self.user_agent}")

    # -- requests ------------------------------------------------------------------------------------

    def _with_retries[T](
        self, method: str, url: str, fn: Callable[[], T], *, attempts: int | None = None, slow_down: bool
    ) -> T:
        self._guard(url)
        attempts = attempts or self.attempts
        last: Exception | None = None
        for attempt in range(attempts):
            self._wait()
            started = self._clock()
            retry_after = 0.0
            try:
                result = fn()
                took = self._clock() - started
                self._next_allowed = self._clock() + max(self.min_interval, took if slow_down else 0.0)
                return result
            except urllib.error.HTTPError as err:
                if err.code not in RETRY_STATUS:
                    raise HttpError(f"{method} {url}: HTTP {err.code}") from err
                last = err
                retry_after = _retry_after(err)
            except (urllib.error.URLError, TimeoutError, OSError, HttpError) as err:
                last = err
            delay = max(
                retry_after, min(self.backoff * BACKOFF_FACTOR**attempt, MAX_WAIT_S), self.min_interval
            )
            self._next_allowed = self._clock() + delay
            if attempt + 1 < attempts:
                log.warning("%s %s failed (%s); retrying in %.0fs", method, url, last, delay)
        raise HttpError(f"{method} {url} failed after {attempts} attempts: {last}")

    def request(
        self,
        url: str,
        *,
        data: dict[str, str] | None = None,
        headers: dict[str, str] | None = None,
        attempts: int | None = None,
    ) -> bytes:
        """The body of a GET, or of a form POST when `data` is given. `attempts` overrides the client's."""
        body = urllib.parse.urlencode(data).encode() if data is not None else None

        def send() -> bytes:
            with self._open(url, body=body, headers={"Accept-Encoding": "gzip", **(headers or {})}) as resp:
                raw = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            return raw

        return self._with_retries(
            "POST" if data is not None else "GET", url, send, attempts=attempts, slow_down=True
        )

    def get_bytes(self, url: str, *, accept: str = "*/*") -> bytes:
        return self.request(url, headers={"Accept": accept})

    def get_text(self, url: str, *, accept: str = "text/html") -> str:
        return self.get_bytes(url, accept=accept).decode("utf-8", "replace")

    def post_form(self, url: str, data: dict[str, str], *, accept: str = "application/json") -> bytes:
        """A form POST (the Overpass API and the Wikidata Query Service take their query this way)."""
        return self.request(url, data=data, headers={"Accept": accept})

    def download(self, url: str, target: Path) -> tuple[int, str]:
        """Stream url to target (atomically); returns (bytes, sha256). Raises when the size is short."""
        self._guard(url)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(target.name + ".part")

        def fetch() -> tuple[int, str]:
            digest = hashlib.sha256()
            size = 0
            with self._open(url, headers={"Accept": "*/*"}) as resp, open(tmp, "wb") as fh:
                expected = resp.headers.get("Content-Length")
                for chunk in iter(lambda: resp.read(CHUNK), b""):
                    fh.write(chunk)
                    digest.update(chunk)
                    size += len(chunk)
            if expected is not None and int(expected) != size:
                raise HttpError(f"GET {url}: got {size} bytes, expected {expected}")
            return size, digest.hexdigest()

        try:
            size, sha = self._with_retries("GET", url, fetch, slow_down=False)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        tmp.replace(target)
        return size, sha


def _disallow_all() -> urllib.robotparser.RobotFileParser:
    parser = urllib.robotparser.RobotFileParser()
    parser.parse(["User-agent: *", "Disallow: /"])
    return parser


def _retry_after(err: urllib.error.HTTPError) -> float:
    value = err.headers.get("Retry-After") if err.headers else None
    try:
        return min(float(value), MAX_WAIT_S) if value else 0.0
    except ValueError:
        return 0.0
