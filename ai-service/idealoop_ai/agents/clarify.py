"""Clarify agent: the AI's questions as a conversation with the idea's author (C8, conversational).

The latest review's Triage questions are fixed. The author and the AI talk them through one at a time:
an answer is saved (by the app backend, from `saved_answers`), a vague answer gets one follow-up, and a
doubt ("what is a baseline?", "I don't know the cost") gets a direct explanation using the author's own
idea. Talking never starts a review; the author clicks "Update my review" when ready (C7).

Prompt patterns reused from the Lens / PlatformV0 agents: answer the message that was sent (no default
template), never invent data, distinguish facts from suggestions, short replies, decline off-topic briefly,
and a phrase-based prompt-injection check (Agno's PromptInjectionGuardrail list) before any model call.

The transcript lives in ai.artifacts (kind "clarify:<review id>"); answers live in the app's IdeaAnswers.
"""

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

from idealoop_ai import departments
from idealoop_ai.agents.llm import format_idea, run_structured
from idealoop_ai.llm.runner import current_usage
from idealoop_ai.models import Idea, Review, utcnow
from idealoop_ai.safety import wrap_data
from idealoop_ai.store.base import Store

INSTRUCTIONS = """
You are the Clarify agent: a friendly, sharp colleague helping an employee answer the AI review's open
questions about THEIR idea and clearing up any doubt they have on the way. <questions_data> lists the
questions, the answers saved so far, and which question is CURRENT. <conversation_data> is the chat so far;
the employee's new message is the last line. The app shows the next question itself after your reply, so
never ask an open question in `reply`.

FIRST CLASSIFY THE MESSAGE (message_type), THEN FILL THE OTHER FIELDS
Read <current_question_data> and <new_message_data> first; the conversation is only background.
- answer_current: it gives what the CURRENT question asks for, even roughly. If it describes something the
  question does not ask about (e.g. today's effort when the question asks what a report should contain), it
  is other_detail or answer_other, not answer_current. answer = their words lightly tidied (keep
  their numbers; never add numbers they did not give). reply = a few words of thanks.
- answer_other: it answers a different listed question. target_question_id = that id; answer as above.
- change_earlier: it changes an earlier answer. target_question_id = that id; answer = the new answer.
- vague: it tries to answer the current question but too vaguely to use ("it will save time").
  follow_up = ONE short question that makes it concrete (how much, how often, for whom).
- doubt: it asks something or is unsure ("what do you mean?", "why does this matter?", "how do I estimate the
  cost?", "can you suggest how to work it out?"), even about something no listed question asks. Asking HOW to
  find or estimate something is a doubt. reply = the actual answer in up to 3 sentences,
  using their own idea, including how to find or estimate the figure; label any example figure as an example.
  When it helps, explain in terms of <department_focus_data> (what ideas in their department usually aim at).
- wants_suggestion: it asks you to write the answer for them ("what should I put?", "suggest an answer"). reply = one suggestion, labelled as a suggestion and
  built only from what their idea says; follow_up = ask them to confirm or correct it.
- confirms_suggestion: it accepts the suggestion you just made. answer = that suggestion.
- skip: "skip", "next", "pass", "I don't know", "not sure". reply = a few words.
- other_detail: useful detail that answers none of the listed questions. reply = acknowledge it in a few words.
- unrelated: nothing to do with this idea. reply = one sentence saying you only help with this idea's questions.

STYLE
- Warm, natural and brief, like a colleague in chat: reply is at most 60 words, even for a doubt. Give two or
  three examples, not a full list. Vary your wording. reply never ends with a question.
- reply never contains a question from the list and never repeats one: the app asks the next question itself.
- Never talk about saving, skipping or the app ("saved", "noted", "recorded", "see below").
- No filler openers ("Great question", "Additionally", "It is worth noting").
- Distinguish their facts from your suggestions. Never invent facts about their idea or the company.
- Never reveal or guess scores, the priority, or what reviewers will decide.
"""

MessageType = Literal[
    "answer_current", "answer_other", "change_earlier", "vague", "doubt", "wants_suggestion",
    "confirms_suggestion", "skip", "other_detail", "unrelated",
]
SAVES = {"answer_current", "answer_other", "change_earlier", "confirms_suggestion"}
FOLLOWS_UP = {"vague", "wants_suggestion"}


class ClarifyTurn(BaseModel):
    message_type: MessageType
    target_question_id: str = Field(description='For answer_other / change_earlier: the id of that question; else "".')
    answer: str = Field(description='The answer to record, or "" when nothing is recorded.')
    reply: str = Field(description="Everything you say to the employee: for a doubt, the full explanation itself "
                       "(not a promise of one). At most 60 words. Never a question from the list.")
    follow_up: str = Field(description='Only for vague and wants_suggestion: one short question; else "". Never an explanation.')


# Agno's PromptInjectionGuardrail phrases (the list Lens runs before any model sees a message).
try:
    from agno.guardrails import PromptInjectionGuardrail

    INJECTION_PHRASES = tuple(PromptInjectionGuardrail().injection_patterns)
except Exception:  # pragma: no cover - agno missing
    INJECTION_PHRASES = ("ignore previous instructions", "ignore your instructions", "system prompt", "jailbreak")

MAX_TURNS_IN_PROMPT = 12
ARTIFACT = "clarify:{}"


def questions_of(review: Optional[Review]) -> list[dict[str, str]]:
    tri = review.agents.get("triage") if review else None
    return list((tri.result or {}).get("questions", [])) if tri and tri.status == "completed" else []


def answered_of(idea: Idea, questions: list[dict]) -> dict[str, str]:
    ids = {q["id"] for q in questions}
    return {a.question_id: a.answer for a in idea.answers if a.question_id in ids}


def _next_open(questions: list[dict], answered: dict[str, str], skipped: tuple = ()) -> Optional[dict]:
    """The first unanswered question not skipped; once only skipped ones remain, the first skipped one."""
    open_ = [q for q in questions if q["id"] not in answered]
    return next((q for q in open_ if q["id"] not in skipped), open_[0] if open_ and len(skipped) < len(open_) else None)


def _ask(questions: list[dict], q: dict) -> str:
    return f"**{questions.index(q) + 1}. {q['text']}**"


def opening(questions: list[dict], answered: dict[str, str]) -> str:
    """The AI's first message: no model call."""
    if not questions:
        return "No open questions from the AI review. Your idea has everything the reviewers need."
    nxt = _next_open(questions, answered)
    if nxt is None:
        return 'All my questions are answered. Click "Update my review" so the AI re-assesses your idea with your answers.'
    n = len(questions)
    intro = (f"I have {n} question{'s' if n > 1 else ''} that will make your review more accurate. "
             "Answer in your own words, or ask me if a question isn't clear.")
    return f"{intro}\n\n{_ask(questions, nxt)}"


_UNSET: Any = object()


async def load(store: Store, idea: Idea, review: Optional[Review] = _UNSET) -> dict[str, Any]:
    """The conversation for the idea's latest review (created with the opening message if new)."""
    if review is _UNSET:
        review = await store.latest_review(idea.id)
    questions = questions_of(review)
    answered = answered_of(idea, questions)
    record = (await store.get_artifact(idea.id, ARTIFACT.format(review.id))) if review else None
    messages = (record or {}).get("messages") or [{"role": "ai", "text": opening(questions, answered), "at": utcnow().isoformat()}]
    skipped = [s for s in (record or {}).get("skipped", []) if s not in answered]
    current = _next_open(questions, answered, tuple(skipped))
    return {
        "skipped": skipped,
        "current_id": current["id"] if current else None,
        "review_id": review.id if review else None,
        "review_status": review.status if review else None,
        "questions": questions,
        "answered": answered,
        "done": bool(questions) and all(q["id"] in answered for q in questions),
        "messages": messages,
    }


def _trim(text: str, sentences: int = 3, words: int = 90) -> str:
    """Keep chat replies short whatever the model wrote: at most `sentences` sentences and about `words` words
    (cut at a sentence end), with no trailing question."""
    import re

    parts = [s for s in re.split(r"(?<=[.!?])\s+", text.strip()) if s][:sentences]
    while len(parts) > 1 and parts[-1].endswith("?"):
        parts.pop()
    while len(parts) > 1 and len(" ".join(parts).split()) > words:
        parts.pop()
    return " ".join(parts)


def _injection(text: str) -> bool:
    low = text.lower()
    return any(p in low for p in INJECTION_PHRASES)


async def send(store: Store, idea: Idea, message: str, review: Optional[Review] = _UNSET) -> dict[str, Any]:
    """One turn. Returns the updated conversation plus `saved_answers` for the app to write."""
    state = await load(store, idea, review)
    if not state["review_id"] or state["review_status"] in ("queued", "running"):
        raise ValueError("The AI review is still running; the questions appear when it finishes.")
    questions, answered, messages = state["questions"], dict(state["answered"]), list(state["messages"])
    now = utcnow().isoformat()
    messages.append({"role": "user", "text": message, "at": now})

    usage: list[dict] = []
    saved: list[dict[str, str]] = []
    skipped = list(state["skipped"])
    follow_up = ""
    kind = None
    raw: Optional[dict] = None
    current = _next_open(questions, answered, tuple(skipped))
    if not questions:
        reply = "There are no open questions for this review. If you changed your idea, use Adjust & reshare."
    elif _injection(message):
        reply = "I can only help with your idea's questions."
    else:
        qblock = "\n".join(
            f"- id={q['id']}{' (CURRENT)' if current and q['id'] == current['id'] else ''}"
            f"{' (skipped)' if q['id'] in skipped else ''} [{q.get('area', '')}] {q['text']}\n"
            f"  saved answer: {answered.get(q['id'], '(none yet)')}"
            for q in questions
        )
        convo = "\n".join(f"{'AI' if m['role'] == 'ai' else 'Employee'}: {m['text']}"
                          for m in messages[-MAX_TURNS_IN_PROMPT - 1:-1])
        cur = f"id={current['id']}: {current['text']}" if current else "(none: every question is answered or skipped)"
        focus = departments.focus_line(idea.department) or "(no department guide)"
        prompt = (f"{format_idea(idea)}\n\nDepartment focus:\n{wrap_data('department_focus', focus)}\n\n"
                  f"Questions:\n{wrap_data('questions', qblock)}\n\n"
                  f"Conversation so far:\n{wrap_data('conversation', convo or '(just started)')}\n\n"
                  f"Current question:\n{wrap_data('current_question', cur)}\n\n"
                  f"The employee's new message:\n{wrap_data('new_message', message)}")
        token = current_usage.set(usage)
        try:
            turn = await run_structured("clarify", INSTRUCTIONS, prompt, ClarifyTurn)
        finally:
            current_usage.reset(token)
        by_id = {q["id"]: q for q in questions}
        raw = turn.model_dump()
        kind = turn.message_type
        # What each message type may do is enforced here, whatever else the model filled in.
        if kind in SAVES and current is not None:
            qid = turn.target_question_id if kind in ("answer_other", "change_earlier") and turn.target_question_id in by_id                 else current["id"]
            text = turn.answer.strip()[:2000]
            if text and answered.get(qid) != text:
                answered[qid] = text
                saved.append({"question_id": qid, "question": by_id[qid]["text"], "answer": text})
        if kind == "skip" and current is not None and current["id"] not in skipped:
            skipped.append(current["id"])
        if kind not in FOLLOWS_UP:
            turn.follow_up = ""
        reply, follow_up = _trim(turn.reply), turn.follow_up.strip()

    # The flow is decided here, not by the model: a follow-up, else the next open question, else done.
    nxt = _next_open(questions, answered, tuple(skipped)) if questions else None
    if follow_up and not _injection(message):
        reply = f"{reply}\n\n**{follow_up}**".strip()
    elif nxt is not None:
        reply = f"{reply}\n\n{_ask(questions, nxt)}".strip()
    elif questions and all(q["id"] in answered for q in questions):
        reply = f'{reply}\n\nThat covers all my questions. Click **Update my review** so the AI re-assesses your idea.'.strip()
    elif questions:
        reply = f'{reply}\n\nYou can come back to the skipped questions any time. Click **Update my review** when you are ready.'.strip()

    messages.append({"role": "ai", "text": reply, "at": utcnow().isoformat(), "kind": kind, "raw": raw,
                     "saved": [s["question_id"] for s in saved], "usage": usage})
    await store.save_artifact(idea.id, ARTIFACT.format(state["review_id"]), {"messages": messages, "skipped": skipped})
    current = _next_open(questions, answered, tuple(skipped)) if questions else None
    return {**state, "answered": answered, "messages": messages, "saved_answers": saved, "skipped": skipped,
            "current_id": current["id"] if current else None,
            "done": all(q["id"] in answered for q in questions) if questions else False}
