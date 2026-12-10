"""R2: the reviewer's one score is computed in code from the Assess scores, the same way everywhere."""

from datetime import datetime, timezone

from idealoop_ai.models import AgentRun, Review
from idealoop_ai.scoring import band, priority_from, queue_entry, review_scores

SIX = {"business_impact": 8, "strategic_alignment": 7, "feasibility": 6, "cost_effectiveness": 5, "innovation": 9, "clarity": 10}


def _review(status="completed", **agents) -> Review:
    runs = {name: AgentRun(agent=name, status=st, result=res) for name, (st, res) in agents.items()}
    return Review(id="r1", idea_id="IDEA-001", status=status, model="test", agents=runs,
                  created_at=datetime.now(timezone.utc))


def test_weighted_score_and_band():
    p = priority_from(SIX)
    # 8x30 + 7x25 + 6x20 + 5x15 + 10x10 = 240 + 175 + 120 + 75 + 100 = 710 -> 71.0 (innovation is not weighted)
    assert p["priority_score"] == 71.0 and p["priority_band"] == "P2"
    assert [b["criterion"] for b in p["breakdown"]] == ["business_impact", "strategic_alignment", "feasibility", "cost_effectiveness", "clarity"]
    assert (band(75), band(74.9), band(60), band(45), band(44.9)) == ("P1", "P2", "P2", "P3", "P4")


def test_legacy_cost_effort_name_and_missing_criterion():
    legacy = {**SIX, "cost_effort": SIX["cost_effectiveness"]}
    del legacy["cost_effectiveness"]
    assert priority_from(legacy)["priority_score"] == 71.0
    assert priority_from({"clarity": 5}) is None


def test_review_states():
    assess = {c: {"score": s, "rationale": "x"} for c, s in SIX.items()}
    scored = review_scores(_review(assess=("completed", assess)))
    assert scored["state"] == "scored" and scored["priority_score"] == 71.0 and scored["average"] == 7.5
    assert review_scores(None) == {"state": "none"}
    assert review_scores(_review(status="needs_clarification"))["state"] == "needs_clarification"
    assert review_scores(_review(status="running", assess=("running", None)))["state"] == "pending"


def test_queue_entry_has_recommendation_and_closest_match():
    assess = {c: {"score": s, "rationale": "x"} for c, s in SIX.items()}
    overlap = {"matches": [{"idea_id": "IDEA-002", "similarity": 0.6, "relation": "related"},
                           {"idea_id": "IDEA-003", "similarity": 0.8, "relation": "overlapping"}]}
    q = queue_entry(_review(assess=("completed", assess), overlap=("completed", overlap),
                            priority=("completed", {"recommended_status": "approved"})))
    assert q["recommendation"] == "approved"
    assert q["top_match"] == {"idea_id": "IDEA-003", "similarity": 0.8, "relation": "overlapping"}
