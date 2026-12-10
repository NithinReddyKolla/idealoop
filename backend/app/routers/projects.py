"""Projects: created by reviewers from one or more ideas, then run by their team.

Everyone can see the portfolio and project pages. Reviewers, the owner and team members can update a
project; whoever a task is assigned to can update that task. Also: My Tasks and the people list used in the forms.
"""
import json
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from ..auth import REVIEW_ROLES, current_user, reviewer
from ..db import get_session
from ..models import (
    Idea, Project, ProjectActivity, ProjectMilestone, ProjectProgress, ProjectRisk, ProjectTask, User, utcnow,
)
from ..schemas import (
    Costing, IdeaRef, MyTaskOut, PersonOut, ProgressPoint, ProjectActivityOut, ProjectCreate, ProjectDetailOut,
    ProjectMilestoneCreate, ProjectMilestoneOut, ProjectOut, ProjectUpdate, RiskCreate, RiskOut, RiskUpdate,
    RoleAllocation, TaskCreate, TaskOut, TaskUpdate,
)
from .. import services as svc

router = APIRouter(tags=["projects"])

ROLE_ORDER = ("PMO", "Devs", "QAs", "DevOps", "AI Engineers")
TASK_LABEL = {"todo": "To Do", "in_progress": "In Progress", "done": "Done"}


# ---------- reading ----------

def progress_of(p: Project) -> int:
    """% of tasks done; with no tasks, % of milestones reached; with neither, 100 only when Completed."""
    if p.tasks:
        return round(100 * sum(1 for t in p.tasks if t.status == "done") / len(p.tasks))
    if p.milestones:
        return round(100 * sum(1 for m in p.milestones if m.is_done) / len(p.milestones))
    return 100 if p.status == "Completed" else 0


def _iso(d: date | None) -> str:
    return d.isoformat() if d else ""


def _team(p: Project) -> list[str]:
    names = [u.name for u in p.members]
    return names if p.owner_name in names else [p.owner_name, *names]


def _out(p: Project) -> dict:
    raw = json.loads(p.roles_json or "{}")
    roles = {r: RoleAllocation.model_validate(raw.get(r, {})) for r in ROLE_ORDER}
    costs = [p.labor_cost, p.infra_cost, p.tooling_cost, p.contingency_cost]
    return dict(
        id=p.code, name=p.name, description=p.description, idea_ids=[i.code for i in p.ideas], owner=p.owner_name,
        department=p.department, status=p.status, health=p.health, duration=p.duration, start_date=p.start_date,
        target_date=_iso(p.target_date), team=_team(p), progress=progress_of(p),
        tasks_done=sum(1 for t in p.tasks if t.status == "done"), tasks_total=len(p.tasks),
        open_risks=sum(1 for r in p.risks if r.status == "open"), roles=roles,
        total_resources=sum(r.count for r in roles.values()), total_hours=sum(r.hours for r in roles.values()),
        costing=Costing(labor_cost=float(p.labor_cost), infra_cost=float(p.infra_cost), tooling_cost=float(p.tooling_cost),
                        contingency_cost=float(p.contingency_cost), total_cost=float(sum(costs))),
        budget_spent=float(p.budget_spent), expected_roi=p.expected_roi, success_metrics=p.success_metrics, notes=p.notes,
        created_by=p.created_by.name, created_at=svc.fmt(p.created_at),
    )


def _task(t: ProjectTask) -> TaskOut:
    return TaskOut(id=t.id, title=t.title, assignee=t.assignee.name if t.assignee else "", due=_iso(t.due_date),
                   priority=t.priority, status=t.status)


def can_edit(p: Project, user: User) -> bool:
    return user.role in REVIEW_ROLES or p.owner_name.lower() == user.name.lower() or any(m.id == user.id for m in p.members)


def visible_to(p: Project, user: User) -> bool:
    """Reviewers see every project; an employee sees the ones they own, are on, have a task in, or that grew from their idea."""
    return (can_edit(p, user) or any(t.assignee_id == user.id for t in p.tasks)
            or any(i.submitted_by_id == user.id for i in p.ideas))


def _detail(p: Project, user: User) -> ProjectDetailOut:
    return ProjectDetailOut(
        **_out(p), can_edit=can_edit(p, user),
        ideas=[IdeaRef(id=i.code, title=i.title, status=i.status, author=i.submitter.name) for i in p.ideas],
        tasks=[_task(t) for t in p.tasks],
        milestones=[ProjectMilestoneOut(id=m.id, name=m.name, due=_iso(m.due_date), done=m.is_done) for m in p.milestones],
        risks=[RiskOut(id=r.id, text=r.text, severity=r.severity, status=r.status) for r in p.risks],
        activity=[ProjectActivityOut(text=a.text, actor=a.actor.name, at=svc.fmt(a.created_at)) for a in reversed(p.activity)],
        progress_history=[ProgressPoint(date=x.day.isoformat(), value=x.value) for x in p.progress],
    )


def _load(s: Session, project_id: int | None = None, *, full: bool = False) -> list[Project]:
    opts = [
        selectinload(Project.ideas).selectinload(Idea.submitter), selectinload(Project.created_by),
        selectinload(Project.members), selectinload(Project.tasks).selectinload(ProjectTask.assignee),
        selectinload(Project.milestones), selectinload(Project.risks),
    ]
    if full:
        opts += [selectinload(Project.activity).selectinload(ProjectActivity.actor), selectinload(Project.progress)]
    q = select(Project).options(*opts).order_by(Project.id).execution_options(populate_existing=True)
    if project_id is not None:
        q = q.where(Project.id == project_id)
    return list(s.scalars(q))


def _get(s: Session, code: str) -> Project:
    p = s.scalar(select(Project).where(Project.code == code.upper()))
    if p is None:
        raise HTTPException(404, f"Project {code} not found.")
    return p


def _editable(s: Session, code: str, user: User) -> Project:
    p = _load(s, _get(s, code).id)[0]
    if not can_edit(p, user):
        raise HTTPException(403, "Only the project team or reviewers can update this project.")
    return p


def _person(s: Session, name: str) -> User:
    u = s.scalar(select(User).where(func.lower(User.name) == name.strip().lower(), User.role.in_(("Submitter", *REVIEW_ROLES))))
    if u is None:
        raise HTTPException(400, f"There is no user named {name.strip()}.")
    return u


def _date(text: str | None) -> date | None:
    return date.fromisoformat(text) if text else None


def _money(v: float) -> Decimal:
    return Decimal(str(round(v, 2)))


def _activity(s: Session, p: Project, text: str, actor: User) -> None:
    s.add(ProjectActivity(project_id=p.id, actor_id=actor.id, text=text[:400]))
    p.updated_at = utcnow()


def _record_progress(s: Session, p: Project) -> None:
    """Today's point on the progress trend (one per day; later changes that day overwrite it)."""
    s.flush()
    s.expire(p, ["tasks", "milestones"])
    today = svc.today_local()
    row = s.get(ProjectProgress, (p.id, today))
    if row is None:
        s.add(ProjectProgress(project_id=p.id, day=today, value=progress_of(p)))
    else:
        row.value = progress_of(p)


def _reply(s: Session, p: Project, user: User) -> ProjectDetailOut:
    s.commit()
    return _detail(_load(s, p.id, full=True)[0], user)


# ---------- projects ----------

@router.get("/projects", response_model=list[ProjectOut])
def list_projects(s: Session = Depends(get_session), user: User = Depends(current_user)):
    return [ProjectOut(**_out(p)) for p in _load(s) if visible_to(p, user)]


@router.get("/projects/{code}", response_model=ProjectDetailOut)
def get_project(code: str, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _load(s, _get(s, code).id, full=True)[0]
    if not visible_to(p, user):
        raise HTTPException(404, f"Project {code} not found.")
    return _detail(p, user)


@router.post("/projects", response_model=ProjectDetailOut, status_code=201)
def create_project(body: ProjectCreate, s: Session = Depends(get_session), user: User = Depends(reviewer)):
    codes = list(dict.fromkeys(c.upper() for c in body.idea_ids))
    ideas = list(s.scalars(select(Idea).where(Idea.code.in_(codes), Idea.status != "Draft")))
    missing = sorted(set(codes) - {i.code for i in ideas})
    if missing:
        raise HTTPException(404, f"Idea {', '.join(missing)} not found.")
    owner = _person(s, body.owner)
    team = {owner.id: owner}
    for name in body.team:
        if name.strip():
            u = _person(s, name)
            team[u.id] = u
    c = body.costing
    p = Project(
        name=body.name, description=body.description, owner_name=owner.name, department=body.department,
        status=body.status, health="On Track", duration=body.duration,
        start_date=body.start_date or svc.today_local().isoformat(), target_date=_date(body.target_date),
        roles_json=json.dumps({r: a.model_dump() for r, a in body.roles.items()}),
        labor_cost=_money(c.labor_cost), infra_cost=_money(c.infra_cost), tooling_cost=_money(c.tooling_cost),
        contingency_cost=_money(c.contingency_cost), expected_roi=body.expected_roi or "Pending ROI baseline",
        success_metrics=body.success_metrics, notes=body.notes, created_by_id=user.id,
        ideas=sorted(ideas, key=lambda i: i.id), members=list(team.values()),
    )
    s.add(p)
    s.flush()
    s.refresh(p)  # the database computes Code (PRJ-001)
    for k, (name, due) in enumerate((("Project kickoff", _date(p.start_date) if len(p.start_date) == 10 else None),
                                     ("Prototype", None), ("User testing", None), ("Production release", p.target_date)), 1):
        s.add(ProjectMilestone(project_id=p.id, sort_order=k, name=name, due_date=due))
    _activity(s, p, "Project created", user)
    for idea in ideas:
        svc.log(s, idea, "ProjectLinked", f"Linked to project {p.code} ({p.name})", user, data={"project": p.code})
        svc.notify(s, "project", f"Your idea '{idea.title}' is now part of project '{p.name}'.", f"/projects/{p.code}",
                   to=idea.submitter)
    svc.notify(s, "project", f"New project '{p.name}' created.", f"/projects/{p.code}")
    _record_progress(s, p)
    return _reply(s, p, user)


@router.put("/projects/{code}", response_model=ProjectDetailOut)
def update_project(code: str, body: ProjectUpdate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    """"Update status": status, health, budget spent and target date."""
    p = _editable(s, code, user)
    changed = []
    if body.status and body.status != p.status:
        p.status = body.status
        _activity(s, p, f"Status changed to {body.status}", user)
        svc.notify(s, "project", f"Project '{p.name}' is now {body.status.lower()}.", f"/projects/{p.code}")
    if body.health and body.health != p.health:
        p.health = body.health
        _activity(s, p, f"Health changed to {body.health}", user)
        if body.health != "On Track":
            svc.notify(s, "risk", f"Project '{p.name}' is {body.health.lower()}.", f"/projects/{p.code}")
    if body.budget_spent is not None and _money(body.budget_spent) != p.budget_spent:
        p.budget_spent = _money(body.budget_spent)
        changed.append("budget spent")
    if body.target_date is not None and _date(body.target_date) != p.target_date:
        p.target_date = _date(body.target_date)
        changed.append("target date")
    if changed:
        _activity(s, p, "Updated " + " and ".join(changed), user)
    _record_progress(s, p)  # a Completed project with no tasks or milestones counts as 100%
    return _reply(s, p, user)


# ---------- tasks ----------

@router.post("/projects/{code}/tasks", response_model=ProjectDetailOut, status_code=201)
def add_task(code: str, body: TaskCreate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _editable(s, code, user)
    assignee = _person(s, body.assignee) if body.assignee.strip() else None
    s.add(ProjectTask(project_id=p.id, title=body.title, assignee_id=assignee.id if assignee else None,
                      due_date=_date(body.due), priority=body.priority, status=body.status))
    _activity(s, p, f"Task '{body.title}' added", user)
    if assignee and assignee.id != user.id:
        svc.notify(s, "project", f"You were assigned '{body.title}' in {p.name}.", f"/projects/{p.code}", to=assignee)
    _record_progress(s, p)
    return _reply(s, p, user)


def _task_of(s: Session, p: Project, task_id: int) -> ProjectTask:
    t = s.get(ProjectTask, task_id)
    if t is None or t.project_id != p.id:
        raise HTTPException(404, f"Task {task_id} is not part of {p.code}.")
    return t


@router.put("/projects/{code}/tasks/{task_id}", response_model=ProjectDetailOut)
def update_task(code: str, task_id: int, body: TaskUpdate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _load(s, _get(s, code).id)[0]
    t = _task_of(s, p, task_id)
    if t.assignee_id != user.id and not can_edit(p, user):
        raise HTTPException(403, "Only the project team, reviewers or the assignee can update this task.")
    if body.status and body.status != t.status:
        _activity(s, p, f"Task '{t.title}' moved to {TASK_LABEL[body.status]}", user)
        t.status = body.status
    if body.title is not None:
        t.title = body.title
    if body.priority is not None:
        t.priority = body.priority
    if body.due is not None:
        t.due_date = _date(body.due)
    if body.assignee is not None:
        new = _person(s, body.assignee) if body.assignee.strip() else None
        if (new.id if new else None) != t.assignee_id:
            t.assignee_id = new.id if new else None
            if new and new.id != user.id:
                svc.notify(s, "project", f"You were assigned '{t.title}' in {p.name}.", f"/projects/{p.code}", to=new)
    t.updated_at = utcnow()
    _record_progress(s, p)
    return _reply(s, p, user)


@router.delete("/projects/{code}/tasks/{task_id}", response_model=ProjectDetailOut)
def delete_task(code: str, task_id: int, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _editable(s, code, user)
    t = _task_of(s, p, task_id)
    _activity(s, p, f"Task '{t.title}' deleted", user)
    s.delete(t)
    _record_progress(s, p)
    return _reply(s, p, user)


# ---------- milestones and risks ----------

@router.post("/projects/{code}/milestones", response_model=ProjectDetailOut, status_code=201)
def add_milestone(code: str, body: ProjectMilestoneCreate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _editable(s, code, user)
    order = max((m.sort_order for m in p.milestones), default=0) + 1
    s.add(ProjectMilestone(project_id=p.id, sort_order=order, name=body.name, due_date=_date(body.due)))
    _activity(s, p, f"Milestone '{body.name}' added", user)
    _record_progress(s, p)
    return _reply(s, p, user)


@router.post("/projects/{code}/milestones/{milestone_id}/toggle", response_model=ProjectDetailOut)
def toggle_milestone(code: str, milestone_id: int, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _editable(s, code, user)
    m = s.get(ProjectMilestone, milestone_id)
    if m is None or m.project_id != p.id:
        raise HTTPException(404, f"Milestone {milestone_id} is not part of {p.code}.")
    m.is_done = not m.is_done
    m.done_at = utcnow() if m.is_done else None
    _activity(s, p, f"Milestone '{m.name}' {'reached' if m.is_done else 'reopened'}", user)
    _record_progress(s, p)
    return _reply(s, p, user)


@router.post("/projects/{code}/risks", response_model=ProjectDetailOut, status_code=201)
def add_risk(code: str, body: RiskCreate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _editable(s, code, user)
    s.add(ProjectRisk(project_id=p.id, text=body.text, severity=body.severity, status="open"))
    _activity(s, p, f"Risk added: {body.text}", user)
    if body.severity == "High":
        svc.notify(s, "risk", f"High risk raised on '{p.name}': {body.text}", f"/projects/{p.code}", reviewers=True)
    return _reply(s, p, user)


@router.put("/projects/{code}/risks/{risk_id}", response_model=ProjectDetailOut)
def update_risk(code: str, risk_id: int, body: RiskUpdate, s: Session = Depends(get_session), user: User = Depends(current_user)):
    p = _editable(s, code, user)
    r = s.get(ProjectRisk, risk_id)
    if r is None or r.project_id != p.id:
        raise HTTPException(404, f"Risk {risk_id} is not part of {p.code}.")
    if body.status and body.status != r.status:
        r.status = body.status
        r.resolved_at = utcnow() if body.status == "resolved" else None
        _activity(s, p, f"Risk {'resolved' if body.status == 'resolved' else 'reopened'}: {r.text}", user)
    if body.severity:
        r.severity = body.severity
    return _reply(s, p, user)


# ---------- my tasks and people ----------

@router.get("/my-tasks", response_model=list[MyTaskOut])
def my_tasks(s: Session = Depends(get_session), user: User = Depends(current_user)):
    rows = s.execute(select(ProjectTask, Project.code, Project.name).join(Project, ProjectTask.project_id == Project.id)
                     .where(ProjectTask.assignee_id == user.id)).all()
    out = [MyTaskOut(**_task(t).model_dump(), project_id=code, project_name=name) for t, code, name in rows]
    for t in out:
        t.assignee = user.name
    return sorted(out, key=lambda t: (t.status == "done", t.due or "9999"))


@router.get("/people", response_model=list[PersonOut])
def people(s: Session = Depends(get_session), _: User = Depends(current_user)):
    """Active users, for owner, team and assignee pickers."""
    users = s.scalars(select(User).where(User.is_active, User.role.in_(("Submitter", *REVIEW_ROLES))).order_by(User.name))
    return [PersonOut(name=u.name, department=u.department or "", role=u.role) for u in users]
