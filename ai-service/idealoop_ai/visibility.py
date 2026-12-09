"""What each role may see. Applied in code (tools and REST views), not left to the prompt.

Decisions (2026-12-09):
- Submitters see feedback and per-criterion scores on their OWN ideas, but not the overall priority
  score, band or the AI's recommended status (no gaming, no pre-empting the committee).
- About other people's ideas, submitters see only title, department and status.
- Reviewers see everything. Implementation owners see their own initiatives in full.
"""

from typing import Any, Optional

from idealoop_ai.models import Idea, Review


def idea_card(idea: Idea) -> dict[str, Any]:
    """The public face of someone else's idea."""
    return {"id": idea.id, "title": idea.title, "department": idea.department, "status": idea.status}


def submitter_review_view(review: Optional[Review], ideas_by_id: dict[str, Idea]) -> dict[str, Any]:
    if review is None:
        return {"review": "not run yet"}
    view: dict[str, Any] = {"review_id": review.id, "status": review.status}
    for name, run in review.agents.items():
        if name == "priority":
            continue  # overall score, band and recommendation stay with reviewers
        if run.status != "completed" or not run.result:
            view[name] = {"status": run.status}
            continue
        result = dict(run.result)
        if name == "duplicate":
            result = {
                "verdict": result["verdict"],
                "similar_ideas": [
                    {
                        **(idea_card(ideas_by_id[m["idea_id"]]) if m["idea_id"] in ideas_by_id else {"id": m["idea_id"]}),
                        "relation": m["relation"],
                        "recommended_action": m["recommended_action"],
                    }
                    for m in result.get("matches", [])
                ],
            }
        elif name == "feasibility":
            result.pop("portfolio_conflicts", None)  # describes other people's ideas
        view[name] = result
    return view


def full_review_view(review: Optional[Review]) -> dict[str, Any]:
    if review is None:
        return {"review": "not run yet"}
    out: dict[str, Any] = {"review_id": review.id, "status": review.status}
    for name, run in review.agents.items():
        out[name] = run.result if run.status == "completed" else {"status": run.status, "error": run.error}
    return out
