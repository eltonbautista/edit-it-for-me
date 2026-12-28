import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import models  # noqa: E402


@pytest.fixture(autouse=True)
def no_downloads(monkeypatch):
    """No test reaches the internet: a model that is not cached is asked of a port nothing listens on."""
    monkeypatch.setattr(models, "BASE", "http://127.0.0.1:9/")
    models._failed.clear()   # as in a new run of the command
