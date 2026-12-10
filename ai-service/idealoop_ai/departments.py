"""Department question banks (conf/department_questions.yaml): what each department's ideas aim at, an example idea,
and the questions worth asking, plus three general questions for any department.

Used by Triage (a menu to pick its questions from, which helps small local models most), by Clarify (the focus line,
to explain a question in the department's terms) and by the Submit page (the focus and example as a hint).
"""

from functools import lru_cache
from typing import Any, Optional

import yaml

from idealoop_ai.config import APP_DIR

BANK_FILE = APP_DIR / "conf" / "department_questions.yaml"
# Department names people may use for the app's codes.
ALIASES = {"development": "Dev", "developer": "Dev", "ui/ux": "Product", "ux": "Product", "ui": "Product"}


@lru_cache
def _bank() -> dict[str, Any]:
    return yaml.safe_load(BANK_FILE.read_text(encoding="utf-8")) or {}


def _key(department: str) -> Optional[str]:
    """The bank's key for a department name, case-insensitive, or None when it has no bank."""
    d = (department or "").strip()
    depts = _bank().get("departments", {})
    for k in depts:
        if k.lower() == d.lower():
            return k
    alias = ALIASES.get(d.lower())
    return alias if alias in depts else None


def guide(department: str) -> Optional[dict[str, Any]]:
    """The department's entry (name, focus, example, questions), or None."""
    k = _key(department)
    return _bank()["departments"][k] if k else None


def general() -> list[dict[str, str]]:
    return list(_bank().get("general", []))


def general_question(qid: str) -> str:
    return next((q["text"] for q in general() if q["id"] == qid), "")


def focus_line(department: str) -> str:
    """One line for prompts, e.g. "QA ideas usually aim at quality, ... For example: Automate ...". "" without a bank."""
    g = guide(department)
    return f"{department} ideas usually aim at {g['focus']}. For example: {g['example']}" if g else ""


def question_menu(department: str) -> str:
    """The Triage menu: the department's questions (if it has a bank), then the general ones, each with its area."""
    g = guide(department)
    lines = []
    if g:
        lines.append(f"{department} questions (focus: {g['focus']}):")
        lines += [f"- [{q['area']}] {q['text']}" for q in g["questions"]]
    lines.append("General questions (any department):")
    lines += [f"- [{q['area']}] {q['text']}" for q in general()]
    return "\n".join(lines)


def public() -> dict[str, dict[str, str]]:
    """For the Submit page: each department's focus and example idea."""
    return {k: {"name": v.get("name", k), "focus": v["focus"], "example": v["example"]}
            for k, v in _bank().get("departments", {}).items()}
