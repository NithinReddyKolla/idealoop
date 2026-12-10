from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

APP_DIR = Path(__file__).resolve().parent
SERVICE_DIR = APP_DIR.parent  # idealoop/ai-service


class Settings(BaseSettings):
    # ai-service/.env is found wherever the process starts (standalone, or mounted in the backend).
    # Real environment variables (e.g. on Render) take precedence over the file.
    model_config = SettingsConfigDict(env_file=SERVICE_DIR / ".env", env_file_encoding="utf-8", extra="ignore")

    # --- LLM routing (see conf/models.yaml) ---
    # AI_PROFILE picks a preset: cloud | local | hybrid. Per-agent env overrides:
    #   AI_MODEL_<AGENT>=provider/model   AI_FALLBACK_<AGENT>=provider/model|none   AI_REASONING_<AGENT>=low
    ai_profile: str = "cloud"
    models_file: Path = APP_DIR / "conf" / "models.yaml"
    prices_file: Path = APP_DIR / "conf" / "prices.yaml"
    ollama_base_url: str = "http://localhost:11434"
    # Ollama's default context is small and silently drops the start of long prompts: always set it.
    ollama_num_ctx: int = 8192
    # Write every prompt sent to a model to output/prompts.log (debugging only; prompts are already masked).
    log_prompts: bool = False

    # Legacy single-provider settings, used only when models.yaml is missing.
    llm_provider: str = "anthropic"
    # Keys are passed to the SDKs explicitly: pydantic-settings reads .env but does not export it.
    anthropic_api_key: str = ""
    openai_api_key: str = ""
    claude_model: str = "claude-opus-5-5"
    openai_model: str = "gpt-5-mini"
    # Effort per workload: reviews need judgement, the pre-submit check needs speed.
    review_effort: str = "medium"
    fast_effort: str = "low"
    chat_effort: str = "medium"
    # Reviewer "second opinion" re-runs a single agent more thoroughly.
    deep_effort: str = "high"
    # Claude only: server-side refusal fallback (re-runs a declined request on a substitute model).
    enable_refusal_fallback: bool = True

    # --- Embeddings ---
    # bge-small-en-v1.5: 384 dimensions like MiniLM, noticeably better at short technical text (C5).
    embedding_model: str = "BAAI/bge-small-en-v1.5"
    duplicate_top_k: int = 5
    # Legacy agents only (reviewer second opinion): ideas below this similarity are not judged.
    duplicate_min_similarity: float = 0.30

    # --- Overlap detection (C5). Tuned on the 8 sample ideas with scripts/tune_overlap.py. ---
    # pair score = 0.75 x problem similarity + 0.25 x topic-tag Jaccard
    overlap_problem_weight: float = 0.75
    # "problem similar" when the pair score reaches this; "solution similar" when the solution vectors do.
    # Samples, cloud Triage: the staging trio scores 0.69-0.74, every other pair <= 0.51.
    # Samples, local qwen3:4b Triage: the trio scores 0.56-0.69, every other pair <= 0.52 (thin margin).
    overlap_problem_high: float = 0.55
    overlap_solution_high: float = 0.80
    overlap_max_candidates: int = 5
    # Live Submit-page check (whole text, no model call) flags a likely duplicate at or above this.
    # Samples: unrelated pairs reach 0.69 on whole text; the staging probe scores 0.80 against IDEA-002.
    draft_likely_duplicate_similarity: float = 0.75
    # Ideas shown at all by the live check.
    draft_min_similarity: float = 0.70
    # The in-memory index re-reads the app's ideas in the background when older than this.
    overlap_index_ttl_s: int = 300

    # --- Priority weights (must sum to 1.0) ---
    weight_business_impact: float = 0.30
    weight_strategic_alignment: float = 0.25
    weight_feasibility: float = 0.20
    weight_cost_effort: float = 0.15
    weight_clarity: float = 0.10

    # --- Storage ---
    # "memory": self-contained demo with the sample ideas.
    # "postgres": the IdeaSphere app's database (Supabase); ideas are read from its tables and the AI
    #             keeps its own data in the `ai` schema.
    store_backend: str = "memory"
    database_url: str = ""
    seed_sample_data: bool = True

    # --- API ---
    # Shared secret the team's backend sends as `Authorization: Bearer <token>`. Empty = auth off (local dev).
    ai_service_token: str = ""
    cors_origins: str = "*"
    # Accept requests only from this machine. Set when the service is mounted inside the public backend.
    ai_loopback_only: bool = False
    # Where to tell the app backend that Triage tagged an idea (B2). Set automatically in embedded mode.
    app_callback_url: str = ""

    company_profile_path: Path = APP_DIR / "context" / "company_profile.md"
    sample_data_path: Path = APP_DIR / "data" / "sample_ideas.json"


@lru_cache
def get_settings() -> Settings:
    return Settings()
