"""One score for reviewers (R2): the priority score, computed in code from a review's Assess scores.

The Priority agent's recommendation is a deferred AI call, but the score itself is arithmetic on numbers
the review already has, so it is available as soon as Assess finishes and costs nothing. Everything that
shows a reviewer a number (the queue, the Library, Reports, the AI evaluation ring, the reviewer assistant)
reads it from here, and the Priority agent uses the same function, so the numbers can never disagree.

Priority score (0-100) = sum of criterion score x 10 x weight / total weight, over:
business impact 30%, strategic alignment 25%, feasibility 20%, cost effectiveness 15%, clarity 10%
(weights from config). Innovation is shown but not weighted. Band: P1 >= 75, P2 >= 60, P3 >= 45, else P4.
"""

from typing import Any, Optional

from idealoop_ai.config import get_settings
from idealoop_ai.models import Review

# Phase C Assess criteria; reviews from before Phase C used "cost_effort" for cost effectiveness.
ASSESS_CRITERIA = ("business_impact", "strategic_alignment", "feasibility", "cost_effectiveness", "innovation", "clarity")
ALIASES = {"cost_effort": "cost_effectiveness"}
# Strongest relation first, then similarity (as the overlap index orders its candidates).
RELATION_RANK = {"duplicate": 0, "overlapping": 1, "related": 2, "unrelated": 3}


def weights() -> dict[str, float]:
    s = get_settings()
    return {
        "business_impact": s.weight_business_impact,
        "strategic_alignment": s.weight_strategic_alignment,
        "feasibility": s.weight_feasibility,
        "cost_effectiveness": s.weight_cost_effort,
        "clarity": s.weight_clarity,
    }


def band(score: float) -> str:
    if score >= 75:
        return "P1"
    if score >= 60:
        return "P2"
    if score >= 45:
        return "P3"
    return "P4"


def priority_from(scores: dict[str, float]) -> Optional[dict[str, Any]]:
    """Priority score, band and breakdown from criterion scores (0-10), or None when a weighted one is missing."""
    scores = {ALIASES.get(k, k): v for k, v in scores.items()}
    w = weights()
    if any(scores.get(c) is None for c in w):
        return None
    total_weight = sum(w.values()) or 1.0
    breakdown = [
        {"criterion": c, "score": scores[c], "weight": wt, "weighted_points": round(scores[c] * 10 * wt / total_weight, 2)}
        for c, wt in w.items()
    ]
    total = round(sum(b["weighted_points"] for b in breakdown), 1)
    return {"priority_score": total, "priority_band": band(total), "breakdown": breakdown}


def criterion_scores(review: Optional[Review]) -> dict[str, float]:
    """The criterion scores of a review: Assess (Phase C), or the legacy evaluation/feasibility/cost results."""
    if review is None:
        return {}
    run = review.agents.get("assess")
    if run and run.status == "completed" and run.result:
        return {c: run.result[c]["score"] for c in ASSESS_CRITERIA if isinstance(run.result.get(c), dict)}
    out: dict[str, float] = {}
    legacy = {"evaluation": ("business_impact", "strategic_alignment", "innovation", "clarity"),
              "feasibility": ("feasibility",), "cost": ("cost_effort",)}
    for agent, fields in legacy.items():
        r = review.agents.get(agent)
        if r and r.status == "completed" and r.result:
            for f in fields:
                if isinstance(r.result.get(f), dict) and "score" in r.result[f]:
                    out[ALIASES.get(f, f)] = r.result[f]["score"]
    return out


def review_scores(review: Optional[Review]) -> dict[str, Any]:
    """What a reviewer sees as the idea's score: state, priority score, band, breakdown and the plain average."""
    if review is None:
        return {"state": "none"}
    if review.status == "needs_clarification":
        return {"state": "needs_clarification"}
    scores = criterion_scores(review)
    p = priority_from(scores)
    if p is None:
        return {"state": "failed" if review.status == "failed" else "pending"}
    return {"state": "scored", **p, "average": round(sum(scores.values()) / len(scores), 1)}


def queue_entry(review: Optional[Review]) -> dict[str, Any]:
    """One idea's row for the reviewer queue: the score plus the AI recommendation and the closest match."""
    out = review_scores(review)
    if review is None:
        return out
    pr = review.agents.get("priority")
    if pr and pr.status == "completed" and pr.result:
        out["recommendation"] = pr.result.get("recommended_status")
    for name in ("overlap", "duplicate"):
        run = review.agents.get(name)
        if run and run.status == "completed" and run.result and run.result.get("matches"):
            top = min(run.result["matches"], key=lambda m: (RELATION_RANK.get(m.get("relation"), 4), -(m.get("similarity") or 0)))
            out["top_match"] = {"idea_id": top["idea_id"], "similarity": top.get("similarity"), "relation": top.get("relation"), "source": "ai"}
            break
    out["review_id"] = review.id
    return out
