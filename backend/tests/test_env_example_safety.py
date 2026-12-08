"""Guard: the tracked backend/.env.example must stay a placeholder template.

Real keys belong only in backend/.env (git-ignored). This test fails if a real
Supabase key (legacy JWT or new sb_* key) is pasted into the template, so the
mistake is caught before it can be committed. Values are never printed.
"""

import re
from pathlib import Path

EXAMPLE = Path(__file__).resolve().parent.parent / ".env.example"
REAL_KEY = re.compile(r"eyJ[A-Za-z0-9_-]{10,}|sb_(secret|publishable)_[A-Za-z0-9_-]{8,}")


def test_env_example_contains_no_real_keys():
    offending = [
        line.split("=", 1)[0].strip()
        for line in EXAMPLE.read_text(encoding="utf-8").splitlines()
        if REAL_KEY.search(line)
    ]
    assert not offending, f"Real keys found in .env.example for: {offending}"


def test_env_example_has_no_real_project_url():
    for line in EXAMPLE.read_text(encoding="utf-8").splitlines():
        if line.startswith("SUPABASE_URL="):
            value = line.split("=", 1)[1].strip()
            assert not value or "your-project" in value or "<" in value or "example" in value, \
                "SUPABASE_URL in .env.example looks like a real project URL"
