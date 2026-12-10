"""Helpers shared by the agents: idea formatting (with data delimiters) and the structured-call entry point.

Models come from the router (idealoop_ai.llm.router) and every call goes through the runner
(idealoop_ai.llm.runner): masking, validation, retries, fallback and usage logging live there.
"""

from typing import Optional, TypeVar

from pydantic import BaseModel

from idealoop_ai.config import get_settings
from idealoop_ai.llm import runner
from idealoop_ai.llm.runner import AgentError  # noqa: F401  (re-exported for callers)
from idealoop_ai.models import Idea, IdeaInput
from idealoop_ai.safety import wrap_data

T = TypeVar("T", bound=BaseModel)


def active_model() -> str:
    """The primary model of the main review agent, for display and the review record."""
    from idealoop_ai.llm.router import route

    return route("assess").primary.key


def format_idea(idea: IdeaInput, label: str = "idea") -> str:
    """An idea as model input. Everything the employee wrote sits inside <label_data> delimiters."""
    meta = []
    if isinstance(idea, Idea):
        meta = [f"ID: {idea.id}", f"Status: {idea.status}"]
    body = (
        f"Title: {idea.title}\n"
        f"Department: {idea.department}\n"
        f"Description: {idea.description}\n"
        f"Expected impact: {idea.expected_impact or '(not stated)'}"
    )
    if isinstance(idea, Idea) and idea.answers:
        body += "\nAnswers to earlier questions:\n" + "\n".join(f"- Q: {a.question}\n  A: {a.answer}" for a in idea.answers)
    return "\n".join(meta + [wrap_data(label, body)])


def format_neighbours(ideas: list[Idea], exclude_id: Optional[str] = None) -> str:
    """The most similar existing ideas (A2: never the whole portfolio). Titles only, which may be shown to authors."""
    lines = [f"- {i.id} [{i.status}] ({i.department}) {i.title}" for i in ideas if i.id != exclude_id]
    return wrap_data("similar_ideas", "\n".join(lines) or "(none)")


# Kept for callers that still pass a whole list; now just the neighbour format.
def format_portfolio(ideas: list[Idea], exclude_id: Optional[str] = None, brief: bool = True) -> str:
    return format_neighbours(ideas, exclude_id)


async def run_structured(name: str, instructions: str, prompt: str, schema: type[T], effort: Optional[str] = None) -> T:
    """Run agent `name` and return a validated `schema`. `effort="deep"` asks for more reasoning (second opinion)."""
    reasoning = "medium" if effort == get_settings().deep_effort or effort == "deep" else None
    return await runner.run_structured(name, instructions, prompt, schema, reasoning=reasoning)


def clamp_score(value: int) -> int:
    return max(0, min(10, int(value)))
