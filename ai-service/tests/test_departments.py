"""The department question banks (conf/department_questions.yaml) that Triage picks its questions from."""

from typing import get_args

from idealoop_ai import departments
from idealoop_ai.agents.triage import QuestionArea

# The app's departments (backend/app/schemas.py Department).
APP_DEPARTMENTS = {"QA", "Dev", "DevOps", "DBA", "PMO", "Admin", "Finance", "Product", "Security", "HR"}


def test_bank_uses_app_departments_and_known_areas():
    bank = departments._bank()
    assert set(bank["departments"]) <= APP_DEPARTMENTS
    areas = set(get_args(QuestionArea))
    for name, d in bank["departments"].items():
        assert d["focus"] and d["example"], name
        assert len(d["questions"]) >= 3, name
        assert all(q["area"] in areas and q["text"].strip() for q in d["questions"]), name
    assert [q["id"] for q in departments.general()] == ["business_need", "business_value", "justification"]


def test_menu_has_the_department_questions_then_the_general_ones():
    qa = departments.question_menu("QA")
    assert "Which testing activity or process are you trying to improve?" in qa
    assert qa.index("QA questions") < qa.index("General questions")
    pmo = departments.question_menu("PMO")  # no bank yet: general questions only
    assert "PMO questions" not in pmo and "What measurable benefits" in pmo


def test_names_and_aliases():
    assert departments.guide("qa")["name"] == "Quality Assurance"
    assert departments.guide("UI/UX")["name"].startswith("Product")
    assert departments.guide("Development")["focus"].startswith("technical feasibility")
    assert departments.focus_line("Security") == ""
    assert departments.general_question("business_need").startswith("What problem does your idea solve")
