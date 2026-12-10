"""Triage agent (C1, B2): structure the idea, tag it, judge completeness, ask what is missing.

Designed to work on a 4B local model: a flat schema, enums for every closed choice (tags come from the
fixed list, so the model cannot invent them), short instructions. Caps are enforced again in code.
"""

import hashlib
import re
from functools import lru_cache
from typing import Literal, Optional

from pydantic import BaseModel, Field, create_model

from idealoop_ai import departments, taxonomy
from idealoop_ai.agents.llm import format_idea, run_structured
from idealoop_ai.embeddings import cosine, embed
from idealoop_ai.models import IdeaInput

QuestionArea = Literal["scope", "metrics", "cost", "risk", "stakeholders", "clarity"]
YES_NO = re.compile(r"^(can|could|will|would|is|are|does|do|did|should|has|have)\b", re.I)

INSTRUCTIONS = """
You are the Triage agent. Read the employee's idea and fill in every field.

- suggested_title: at most 8 words, naming the outcome.
- problem, solution: one short sentence each, in your own words. Use "" if the idea does not say.
- success_metric: the measurable result if stated, else "".
- Tags: choose ONLY from the allowed values. type: exactly 1. priority: exactly 1. topic: 1-2.
- new_tag_label: only if an important topic is missing from the topic list, a short label for it; otherwise "".
- Be strict with these three yes/no checks; answer false when in doubt:
  has_clear_problem: the idea says who has what problem or inconvenience today (not just "it would be better").
  has_concrete_solution: the idea says what would be built, bought or changed, specifically enough to estimate.
  has_measurable_outcome: the idea states a measurable result (hours, %, money, counts), not a feeling.
- missing: at most 3 short phrases naming what is missing (empty if nothing).
- questions: at most 3 short questions (under 20 words each) that would fill the most important gaps, most
  important first, each with its area. No questions if all three checks are true.
  Start from <question_menu>: pick the menu questions that fill the gaps and REWRITE each for this idea (name
  their process, tool or team). Every question is open (What / Which / How / Who): turn a yes/no menu question
  into an open one ("Which CI/CD tools would it need to work with?", not "Will it integrate with CI/CD tools?").
  Skip a menu question the idea already answers: if it names its process, users or tool, do not ask which
  process, users or tool. Write your own question only when no menu question fits the gap.
"""


class TriageQuestionOut(BaseModel):
    text: str = Field(description="One open question for the author (What / Which / How / Who / Why), under 20 words, "
                      "about something the idea does not already say. Never a yes/no question (Can / Will / Is / Does).")
    area: QuestionArea


def _enum(facet: str):
    values = tuple(taxonomy.slugs(facet)) or ("other",)
    return Literal[values]  # type: ignore[valid-type]


@lru_cache
def triage_schema() -> type[BaseModel]:
    """The model-facing schema, with the current tag list as enums."""
    return create_model(
        "TriageOutput",
        suggested_title=(str, ...),
        problem=(str, ...),
        solution=(str, ...),
        success_metric=(str, ...),
        idea_type=(Literal["innovation", "process", "facilities", "other"], ...),
        type_tag=(_enum("type"), ...),
        priority_tag=(_enum("priority"), ...),
        topic_tags=(list[_enum("topic")], Field(description="1-2 values")),
        new_tag_label=(str, Field(description='Short label, or "" if none')),
        has_clear_problem=(bool, ...),
        has_concrete_solution=(bool, ...),
        has_measurable_outcome=(bool, ...),
        missing=(list[str], ...),
        questions=(list[TriageQuestionOut], Field(description="At most 3")),
    )


# --------------------------------------------------------------------------- stored result

class TriageQuestion(BaseModel):
    id: str
    text: str
    area: QuestionArea


class ProposedTag(BaseModel):
    slug: str
    label: str
    facet: str = "topic"


class TriageResult(BaseModel):
    suggested_title: str
    problem: str
    solution: str
    beneficiaries: str = ""  # no longer asked (POC slim-down); kept so older stored results still load
    success_metric: str
    cost_hints: str = ""
    idea_type: str
    tags: dict[str, list[str]]  # facet -> slugs, all from the fixed list
    proposed_tag: Optional[ProposedTag] = None  # not shown to anyone until approved
    completeness: Literal["low", "medium", "high"]
    clarity_score: int = 5  # 0-10, from the same checks; shown when the review stops early (C2)
    missing: list[str]
    questions: list[TriageQuestion]

    @property
    def sensitive(self) -> bool:
        return taxonomy.SENSITIVE_TAG in self.tags.get("priority", [])


EXISTING_TAG_SIMILARITY = 0.85  # a proposed label this close to an existing tag label uses that tag instead


# idea_type follows the type tag where they overlap, so the two never disagree (small models often do).
TYPE_FROM_TAG = {"facilities-request": "facilities", "process-change": "process"}

# A description this short is too vague to evaluate, whatever the model says (small models are lenient).
MIN_WORDS = 15


def completeness_of(problem: bool, solution: bool, outcome: bool, words: int) -> str:
    """Completeness is decided in code from the model's three checks (reliable even on a 4B model)."""
    # Stop early only when there is too little text, or neither a problem nor a solution: an idea with one of
    # the two can still be assessed (clarity scores low and the author gets questions).
    if words < MIN_WORDS or not (problem or solution):
        return "low"
    return "high" if problem and solution and outcome else "medium"


def clarity_of(problem: bool, solution: bool, outcome: bool, words: int) -> int:
    score = 1 + 3 * problem + 3 * solution + 2 * outcome
    return min(score, 3) if words < MIN_WORDS else score


def question_id(text: str) -> str:
    return "q_" + hashlib.sha1(text.strip().lower().encode("utf-8")).hexdigest()[:8]


def _dedupe(values: list[str], cap: int) -> list[str]:
    return list(dict.fromkeys(values))[:cap]


async def _match_or_propose(label: str) -> tuple[Optional[str], Optional[ProposedTag]]:
    """(existing slug, None) if the label matches a topic tag closely enough, else (None, proposed tag)."""
    label = label.strip()
    if not label:
        return None, None
    topics = taxonomy.by_facet()["topic"]
    if not topics:
        return None, ProposedTag(slug=taxonomy.slugify(label), label=label)
    vectors = await embed([label] + [t["label"] for t in topics])
    best = max(range(len(topics)), key=lambda i: cosine(vectors[0], vectors[i + 1]))
    if cosine(vectors[0], vectors[best + 1]) >= EXISTING_TAG_SIMILARITY:
        return topics[best]["slug"], None
    return None, ProposedTag(slug=taxonomy.slugify(label), label=label[:100])


async def run_triage(idea: IdeaInput) -> TriageResult:
    # The department's question menu (conf/department_questions.yaml): picking beats inventing, most of all for small models.
    menu = f"<question_menu>\n{departments.question_menu(idea.department)}\n</question_menu>"
    out = await run_structured("triage", INSTRUCTIONS, f"{format_idea(idea)}\n\n{menu}", triage_schema())
    caps = {f: taxonomy.LIMITS[f][1] for f in taxonomy.FACETS}
    tags = {
        "type": [out.type_tag],
        "priority": [out.priority_tag],
        "topic": _dedupe(out.topic_tags, caps["topic"]),
    }
    existing, proposed = await _match_or_propose(out.new_tag_label)
    if existing and existing not in tags["topic"]:
        tags["topic"] = (tags["topic"] + [existing])[: caps["topic"]]

    questions, seen = [], set()
    for q in out.questions:
        qid = question_id(q.text)
        if q.text.strip() and qid not in seen:
            seen.add(qid)
            questions.append(TriageQuestion(id=qid, text=q.text.strip(), area=q.area))
    # A yes/no answer tells reviewers nothing: drop yes/no questions, unless that would leave none.
    open_ones = [q for q in questions if not YES_NO.match(q.text)]
    questions = open_ones or questions
    answers = " ".join(a.answer for a in getattr(idea, "answers", []))  # answers count as part of the idea (C8)
    words = len(f"{idea.description} {idea.expected_impact} {answers}".split())
    completeness = completeness_of(out.has_clear_problem, out.has_concrete_solution, out.has_measurable_outcome, words)
    if completeness == "high":
        questions = []
    elif completeness == "low" and not questions:  # never leave the author stuck without a question
        text = departments.general_question("business_need") or "What problem does your idea solve, and why does it matter?"
        questions = [TriageQuestion(id=question_id(text), text=text, area="clarity")]

    return TriageResult(
        suggested_title=out.suggested_title.strip()[:120],
        problem=out.problem.strip(),
        solution=out.solution.strip(),
        success_metric=out.success_metric.strip(),
        idea_type=TYPE_FROM_TAG.get(out.type_tag, out.idea_type),
        tags=tags,
        proposed_tag=proposed,
        completeness=completeness,
        clarity_score=clarity_of(out.has_clear_problem, out.has_concrete_solution, out.has_measurable_outcome, words),
        missing=[m.strip() for m in out.missing if m.strip()][:3],
        questions=questions[:3],
    )
