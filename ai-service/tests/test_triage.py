"""C1/B2: Triage output rules, applied in code so they hold even on a small local model."""

import pytest

from idealoop_ai import taxonomy
from idealoop_ai.agents import triage
from idealoop_ai.llm import runner
from idealoop_ai.models import IdeaInput


def test_completeness_rule():
    assert triage.completeness_of(True, True, True, 40) == "high"
    assert triage.completeness_of(True, True, False, 40) == "medium"
    assert triage.completeness_of(False, True, True, 40) == "low"
    assert triage.completeness_of(True, True, True, 12) == "low"  # too short, whatever the model says


def test_schema_uses_the_fixed_tag_list_as_enums():
    schema = triage.triage_schema().model_json_schema()
    defs = str(schema)
    assert "staging-environment" in defs and "facilities-request" in defs
    assert "completeness" not in schema["properties"]  # decided in code, not by the model


@pytest.mark.asyncio
async def test_caps_dedupe_ids_and_no_questions_when_complete(monkeypatch):
    schema = triage.triage_schema()

    async def fake(spec, system, prompt, s):
        return runner._Reply(content=schema(
            suggested_title="Book staging environments", problem="p", solution="s", beneficiaries="QA",
            success_metric="", cost_hints="", idea_type="innovation", type_tag="automation",
            priority_tags=["engineering-productivity", "engineering-productivity", "cloud-cost", "billing-accuracy"],
            topic_tags=["staging-environment", "environment-booking", "deployment-safety", "test-automation"],
            tech_tags=["slack"], beneficiary_tags=["qa"], new_tag_label="",
            has_clear_problem=True, has_concrete_solution=True, has_measurable_outcome=False, missing=["a metric"],
            questions=[{"text": "How many squads?", "area": "metrics"}, {"text": "How many squads?", "area": "metrics"},
                       {"text": "Which tool?", "area": "scope"}, {"text": "Cost?", "area": "cost"}, {"text": "Risk?", "area": "risk"}],
        ))

    monkeypatch.setattr(runner, "_invoke", fake)
    idea = IdeaInput(title="T", department="QA", description=" ".join(["word"] * 30), expected_impact="")
    r = await triage.run_triage(idea)
    assert r.tags["priority"] == ["engineering-productivity", "cloud-cost"]  # deduped, capped at 2
    assert len(r.tags["topic"]) == 3
    assert r.completeness == "medium"
    assert len(r.questions) == 3 and len({q.id for q in r.questions}) == 3
    assert r.questions[0].id == triage.question_id("How many squads?")


def test_sensitive_flag():
    r = triage.TriageResult(
        suggested_title="t", problem="", solution="", beneficiaries="", success_metric="", cost_hints="",
        idea_type="innovation", tags={"priority": [taxonomy.SENSITIVE_TAG]}, completeness="medium", missing=[], questions=[],
    )
    assert r.sensitive
