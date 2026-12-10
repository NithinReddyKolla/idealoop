"""The tag list (B1/B2). Source of truth: the app's "Tags" table, loaded from backend/app/data/tags.yaml.

Postgres store: startup reads the active tags from the table. Memory store and tests: read the YAML directly.
The list is fixed for the life of the process, so the prompt prefix built from it stays byte-identical.
"""

import re
from functools import lru_cache
from typing import Optional

import yaml

from idealoop_ai.config import SERVICE_DIR

FACETS = ("type", "priority", "topic", "tech", "beneficiary")
# The facets Triage picks from (POC: at most 4 tags per idea). Tech and beneficiary tags stay in the list for
# people to add by hand.
AI_FACETS = ("type", "priority", "topic")
# How many tags Triage may pick per facet: (min, max).
LIMITS = {"type": (1, 1), "priority": (1, 1), "topic": (1, 2), "tech": (0, 0), "beneficiary": (0, 0)}
SENSITIVE_TAG = "compliance-privacy"

_YAML_CANDIDATES = (
    SERVICE_DIR / "app" / "data" / "tags.yaml",                 # Docker image: backend app copied to /srv/app
    SERVICE_DIR.parent / "backend" / "app" / "data" / "tags.yaml",  # repo layout
)

_tags: Optional[list[dict]] = None


def _from_yaml() -> list[dict]:
    path = next((p for p in _YAML_CANDIDATES if p.is_file()), None)
    if path is None:
        return []
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return [{"slug": s, "label": l, "facet": f} for f, tags in data.items() for s, l in (tags or {}).items()]


def set_tags(tags: list[dict]) -> None:
    """Use this list (from the database) for the rest of the process."""
    global _tags
    _tags = [t for t in tags if t.get("facet") in FACETS]
    by_facet.cache_clear()


def tags() -> list[dict]:
    global _tags
    if _tags is None:
        _tags = _from_yaml()
    return _tags


@lru_cache
def by_facet() -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {f: [] for f in FACETS}
    for t in tags():
        out[t["facet"]].append(t)
    return out


def slugs(facet: str) -> list[str]:
    return [t["slug"] for t in by_facet()[facet]]


def label_of(slug: str) -> str:
    return next((t["label"] for t in tags() if t["slug"] == slug), slug)


def prompt_section() -> str:
    """The tag list as it appears in the shared prompt prefix (stable ordering)."""
    if not tags():
        return ""
    lines = ["<tag_list>"]
    for f in AI_FACETS:
        lo, hi = LIMITS[f]
        count = f"exactly {lo}" if lo == hi else f"{lo}-{hi}"
        lines.append(f"{f} (pick {count}): " + ", ".join(f"{t['slug']} ({t['label']})" for t in by_facet()[f]))
    lines.append("</tag_list>")
    return "\n".join(lines)


def slugify(label: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")[:60] or "tag"
