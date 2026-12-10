"""Prompt structure (A2).

Every system prompt is:  SHARED_PREFIX  +  agent instructions.
SHARED_PREFIX is byte-identical for every agent (role line, data-handling rule, company profile), so
providers can cache that shared beginning. The idea itself and other context go in the user message.

Each agent's instructions carry a version; bump it whenever the instructions change. Versions are part
of the review cache key (A4), so a prompt change re-runs reviews instead of serving stale results.
"""

from functools import lru_cache

from idealoop_ai import taxonomy
from idealoop_ai.config import get_settings
from idealoop_ai.safety import DATA_RULE

PROMPT_VERSIONS: dict[str, str] = {
    "triage": "7",
    "overlap": "3",
    "assess": "3",
    "improve": "6",
    "clarify": "9",
    "priority": "3",
    "coach": "2",
    # legacy agents (replaced in Phase C)
    "duplicate": "2",
    "evaluation": "2",
    "feasibility": "2",
    "cost": "2",
    "improvement": "2",
    "merge": "1",
    "execution_plan": "1",
    "committee_summary": "1",
    "progress_update": "1",
}


@lru_cache
def shared_prefix() -> str:
    profile = get_settings().company_profile_path.read_text(encoding="utf-8").strip()
    return (
        "You are one of the AI agents of IdeaSphere, an employee idea and innovation platform. "
        "Reviewers and employees rely on you for honest, specific, well-grounded judgements.\n\n"
        f"{DATA_RULE}\n\n"
        "Base every judgement on the submitted idea and the company context below. Cite specifics. Do not invent "
        "facts about the company beyond this context; when information is missing, say so and state your assumption. "
        "Never mention your tools, function names or internal steps to the user.\n\n"
        f"<company_context>\n{profile}\n</company_context>\n\n"
        "Ideas are tagged from this fixed list (tag slug, then label):\n"
        f"{taxonomy.prompt_section()}"
    )


def reset_prefix() -> None:
    """Rebuild the prefix (after the tag list is loaded at startup)."""
    shared_prefix.cache_clear()


def system_for(instructions: str) -> str:
    """The full system prompt for an agent: the shared prefix, then the agent's own instructions."""
    return f"{shared_prefix()}\n\n## Your task\n{instructions.strip()}"


def version_of(agent: str) -> str:
    return PROMPT_VERSIONS.get(agent, "1")
