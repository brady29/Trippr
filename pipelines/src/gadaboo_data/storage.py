"""Optional upload of a run to gs://$DATA_BUCKET, mirroring the local out/ layout.

Uses the gcloud CLI (already signed in on the GitHub runner by google-github-actions/auth), so the
package needs no Google Cloud client library.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
from pathlib import Path

from .layout import upload_paths

log = logging.getLogger(__name__)


def run_paths(out: Path, date: str) -> list[Path]:
    """What is uploaded for one run: the folders and reports layout.run_artefacts marks as uploaded (it also
    says what is left out, and why), of those that exist."""
    return upload_paths(out, date)


def upload(out: Path, date: str, bucket: str) -> list[str]:
    gcloud = shutil.which("gcloud")
    if not gcloud:
        raise RuntimeError("DATA_BUCKET is set but the gcloud CLI is not installed")
    uploaded = []
    for path in run_paths(out, date):
        rel = path.relative_to(out).as_posix()
        dest = f"gs://{bucket}/{rel}"
        if path.is_dir():
            cmd = [gcloud, "storage", "rsync", "--recursive", str(path), dest]
        else:
            cmd = [gcloud, "storage", "cp", str(path), dest]
        log.info("uploading %s -> %s", rel, dest)
        subprocess.run(cmd, check=True)
        uploaded.append(dest)
    return uploaded
