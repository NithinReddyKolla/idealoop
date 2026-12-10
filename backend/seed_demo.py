r"""E1: reset the database to the demo state. Run from the backend folder:

    .venv\Scripts\python.exe seed_demo.py                                   (shows the plan; changes nothing)
    .venv\Scripts\python.exe seed_demo.py --confirm-reset --password "..."  (wipes ideas, projects, AI data; reseeds)
    add --no-ai to skip the AI reviews (no model calls; the ideas then show "No score yet")

What it does, with --confirm-reset:
* Empties ideas (and everything hanging off them), projects, notifications, AI usage counters, and the AI service's
  own tables (ai.reviews, ai.artifacts, ai.idea_embeddings, ai.overlap_pairs). User accounts are NEVER deleted:
  the demo accounts below are created, or their password reset to --password.
* Adds the 8 sample ideas (ai-service/idealoop_ai/data/sample_ideas.json), dated across the last 5 months, with
  fictional authors. The demo employee owns IDEA-004 and IDEA-008, so their home has something under "Needs you".
* Statuses: 001 Under Review (waiting > 5 working days), 002 Submitted, 003 Approved and in delivery (2 of 4
  milestones, 2 months of impact readings), 004 Needs Revision, 005 Parked, 006 Submitted, 007 Approved,
  008 Submitted and too vague (the AI asks questions).
* Runs the real AI review of every idea once (so nothing on stage calls the AI except a live submission), plus the
  priority step for the ideas with the committee or decided, and writes the AI's tags.

Accounts: "Demo Employee" (Submitter) and "Demo Reviewer" (Reviewer) get --password. Fictional authors get a random
password nobody knows (they exist only as names on the ideas).
"""
import argparse
import asyncio
import json
import os
import secrets
import sys
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
AI_DIR = HERE.parent / "ai-service"
SAMPLES = AI_DIR / "idealoop_ai" / "data" / "sample_ideas.json"

DEMO_EMPLOYEE, DEMO_REVIEWER = "Demo Employee", "Demo Reviewer"
# sample id -> (author, author's department, status, submitted days ago)
PLAN = {
    "IDEA-001": ("Priya Nair", "QA", "Under Review", 140),
    "IDEA-002": ("Arjun Mehta", "Dev", "Submitted", 118),
    "IDEA-003": ("Kavya Iyer", "DevOps", "Approved", 125),
    "IDEA-004": (DEMO_EMPLOYEE, "DBA", "Needs Revision", 96),
    "IDEA-005": ("Rohan Das", "PMO", "Parked", 80),
    "IDEA-006": ("Meera Joshi", "Admin", "Submitted", 40),
    "IDEA-007": ("Vikram Rao", "DBA", "Approved", 62),
    "IDEA-008": (DEMO_EMPLOYEE, "Dev", "Submitted", 6),
}
RATIONALE = {
    "IDEA-003": "Clear cost saving with a small, low-risk MVP on the existing pipelines. Approved for a 4-week pilot.",
    "IDEA-004": "Promising, but please add how many migration incidents happen today and which pipelines it would plug into.",
    "IDEA-005": "Useful, but it depends on calendar access we cannot grant this quarter. On hold until then.",
    "IDEA-007": "Removes real compliance risk in lower environments with modest effort. Approved.",
}
MILESTONES = [("Requirements complete", -70, True), ("Prototype complete", -50, True), ("Pilot validation", 10, False), ("Rollout", 30, False)]
METRICS = [("Hours saved / month", "hours", 40), ("Teams onboarded", "count", 4)]
READINGS = [(2, {0: 26, 1: 2}), (1, {0: 34, 1: 3})]  # months ago -> {metric index: value}


def months_ago(n: int) -> str:
    d = date.today().replace(day=1)
    for _ in range(n):
        d = (d - timedelta(days=1)).replace(day=1)
    return d.strftime("%Y-%m")


def parse() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--confirm-reset", action="store_true", help="Really wipe and reseed (without it: dry run).")
    p.add_argument("--password", default="", help="Password for the Demo Employee and Demo Reviewer accounts.")
    p.add_argument("--no-ai", action="store_true", help="Skip the AI reviews (no model calls).")
    return p.parse_args()


def main() -> None:
    args = parse()
    sys.path.insert(0, str(HERE))
    from app.db import DATABASE_URL

    host = DATABASE_URL.split("@")[-1].split("/")[0] if "@" in DATABASE_URL else "(local)"
    ideas = json.loads(SAMPLES.read_text(encoding="utf-8"))
    print(f"Database: {host}")
    print("Plan:")
    for i in ideas:
        author, dept, status, days = PLAN[i["id"]]
        print(f"  {i['id']}  {status:15} {days:4} days ago  {author:14} {i['title']}")
    if not args.confirm_reset:
        print("\nDry run: nothing changed. Add --confirm-reset --password \"...\" to wipe this database and reseed it.")
        return
    if len(args.password) < 8:
        sys.exit("--password must be at least 8 characters (it is set on the two demo accounts).")
    reset_and_seed(args, ideas)
    if not args.no_ai:
        asyncio.run(run_ai([f"IDEA-{n:03d}" for n in range(1, len(ideas) + 1)]))
    print("\nDone. Sign in as 'Demo Employee' or 'Demo Reviewer' with the password you gave.")


def reset_and_seed(args, ideas: list[dict]) -> None:
    from sqlalchemy import select, text

    from app.auth import hash_password
    from app.db import SessionLocal, engine
    from app.models import Comment, Idea, IdeaEvent, ImpactMetric, ImpactReading, Implementation, Milestone, User
    from app.setup import init_database

    init_database()
    with engine.begin() as conn:
        conn.exec_driver_sql('TRUNCATE "Ideas", "Projects", "Notifications", "NotificationReads", "AiUsageCounters" '
                             'RESTART IDENTITY CASCADE')
        for table in ("ai.reviews", "ai.artifacts", "ai.idea_embeddings", "ai.overlap_pairs"):
            if conn.exec_driver_sql(f"SELECT to_regclass('{table}') IS NOT NULL").scalar():
                conn.exec_driver_sql(f"TRUNCATE {table}")
    print("Emptied ideas, projects, notifications and the AI tables (accounts kept).")

    with SessionLocal() as s:
        def user(name: str, role: str, dept: str, password: str | None) -> User:
            u = s.scalar(select(User).where(User.name == name))
            if u is None:
                u = User(name=name, role=role, department=dept, is_active=True,
                         password_hash=hash_password(password or secrets.token_urlsafe(24)))
                s.add(u)
            elif password:
                u.password_hash, u.is_active = hash_password(password), True
            s.flush()
            return u

        reviewer = user(DEMO_REVIEWER, "Reviewer", "PMO", args.password)
        user(DEMO_EMPLOYEE, "Submitter", "Dev", args.password)
        now = datetime.utcnow().replace(microsecond=0)

        def event(idea: Idea, kind: str, msg: str, actor: User, when: datetime, frm=None, to=None, data=None) -> None:
            s.add(IdeaEvent(idea_id=idea.id, event_type=kind, from_status=frm, to_status=to, message=msg,
                            actor_id=actor.id, created_at=when, data_json=json.dumps(data) if data else None))

        for raw in ideas:
            author_name, dept, status, days = PLAN[raw["id"]]
            author = user(author_name, "Submitter", dept, None)
            at = now - timedelta(days=days)
            idea = Idea(title=raw["title"], department=raw["department"], problem="", solution=raw["description"],
                        expected_impact=raw.get("expected_impact") or "", status=status, submitted_by_id=author.id,
                        submitted_at=at, updated_at=at, decision_rationale=RATIONALE.get(raw["id"], ""))
            s.add(idea)
            s.flush()
            event(idea, "Submitted", "Submitted & AI-reviewed", author, at, None, "Submitted")
            if status != "Submitted":
                event(idea, "StatusChanged", "Review started", reviewer, at + timedelta(days=2), "Submitted", "Under Review")
            if status in ("Approved", "Needs Revision", "Parked", "Rejected"):
                when = at + timedelta(days=4)
                event(idea, "StatusChanged", f"Decision: {status} ({idea.decision_rationale})", reviewer, when, "Under Review", status,
                      {"decision": status, "rationale": idea.decision_rationale})
                s.add(Comment(idea_id=idea.id, author_id=reviewer.id, role="reviewer", kind="Decision",
                              body=f"{status}: {idea.decision_rationale}", created_at=when))
            if raw["id"] == "IDEA-003":  # in delivery: 2 of 4 milestones, 2 months of impact
                start = at + timedelta(days=5)
                s.add(Implementation(idea_id=idea.id, owner_id=author.id, status="In progress", started_at=start,
                                     target_date=date.today() + timedelta(days=30), resources=3, duration="8 weeks"))
                s.flush()
                for k, (name, due_in, done) in enumerate(MILESTONES, start=1):
                    s.add(Milestone(idea_id=idea.id, sort_order=k, name=name, due_date=date.today() + timedelta(days=due_in),
                                    is_done=done, completed_at=now + timedelta(days=due_in) if done else None))
                metrics = []
                for k, (name, unit, planned) in enumerate(METRICS, start=1):
                    m = ImpactMetric(idea_id=idea.id, sort_order=k, name=name, unit=unit, planned_value=Decimal(planned),
                                     actual_value=Decimal(0))
                    s.add(m)
                    metrics.append(m)
                s.flush()
                for back, values in READINGS:
                    for idx, v in values.items():
                        s.add(ImpactReading(metric_id=metrics[idx].id, period=months_ago(back), value=Decimal(v),
                                            note="Monthly check-in", reported_by_id=author.id))
                        metrics[idx].actual_value = Decimal(v)
                event(idea, "MilestoneDone", "Milestone done: Prototype complete", author, now - timedelta(days=50))
        s.commit()
        print("Added the 8 sample ideas, the demo accounts, and IDEA-003's delivery with 2 months of impact.")


async def run_ai(codes: list[str]) -> None:
    """Real AI reviews, once, through the AI service code (same database). Then the AI's tags into the app tables."""
    os.environ["APP_CALLBACK_URL"] = ""  # write the tags here, not through the running backend
    os.environ["STORE_BACKEND"] = "postgres"  # the same database as the app (DATABASE_URL from backend/.env)
    sys.path.insert(0, str(AI_DIR))
    from idealoop_ai import main as ai_main
    from idealoop_ai.pipeline import start_priority, start_review
    from idealoop_ai.store import get_store

    await ai_main.startup()
    store = get_store()

    async def finished(code: str, priority: bool = False, timeout: float = 600) -> None:
        t0 = asyncio.get_event_loop().time()
        while asyncio.get_event_loop().time() - t0 < timeout:
            r = await store.latest_review(code)
            if r and r.status in ("completed", "needs_clarification", "failed"):
                if not priority or r.agents.get("priority") is None or r.agents["priority"].status in ("completed", "failed", "skipped"):
                    return
            await asyncio.sleep(2)
        print(f"  {code}: still running after {timeout:.0f} s")

    for code in codes:  # one at a time, so the overlap step sees the ideas reviewed before it
        await start_review(store, code, kind="full", force=True)
        await finished(code)
        r = await store.latest_review(code)
        print(f"  {code}: {r.status if r else 'no review'}")
    for code in codes:
        if PLAN[code][2] != "Submitted" or code == "IDEA-002":
            if await start_priority(store, code):
                await finished(code, priority=True)
    await write_tags(store, codes)
    await ai_main.shutdown()


async def write_tags(store, codes: list[str]) -> None:
    from sqlalchemy import select

    from app.db import SessionLocal
    from app.models import Idea
    from app.routers.tags import apply_ai_tags

    with SessionLocal() as s:
        for code in codes:
            r = await store.latest_review(code)
            tri = r.agents.get("triage") if r else None
            if tri and tri.status == "completed" and tri.result:
                idea = s.scalar(select(Idea).where(Idea.code == code))
                apply_ai_tags(s, idea, tri.result.get("tags", {}), tri.result.get("proposed_tag"))
        s.commit()
    print("Wrote the AI's tags.")


if __name__ == "__main__":
    main()
