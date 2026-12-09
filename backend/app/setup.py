"""First-start setup, run when the API starts.

* Creates the tables from schema_postgres.sql if they do not exist yet, and applies UPGRADES.
* Creates the starting accounts named in the environment, if they do not exist yet:
    ADMIN_PASSWORD      -> user "Admin"     (Admin)
    REVIEWER_PASSWORD   -> user "Reviewer"  (Reviewer)
    SUBMITTER_PASSWORD  -> user "Submitter" (Submitter)
  An account that already exists is never changed, so a password changed later is kept.
"""
import logging
import os
from pathlib import Path

from sqlalchemy import func, inspect, select

from .auth import hash_password
from .db import SessionLocal, engine
from .models import User

log = logging.getLogger("uvicorn.error")

STARTING_ACCOUNTS = (("Admin", "Admin", "ADMIN_PASSWORD"),
                     ("Reviewer", "Reviewer", "REVIEWER_PASSWORD"),
                     ("Submitter", "Submitter", "SUBMITTER_PASSWORD"))


# Changes to tables that already existed in an older schema_postgres.sql. They run on every start, after the
# CREATE ... IF NOT EXISTS part of the schema, so each one must be safe to repeat.
UPGRADES = (
    """ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "IsReviewer" BOOLEAN GENERATED ALWAYS AS ("Role" = 'Reviewer') STORED""",
    """ALTER TABLE "Implementations"
         ADD COLUMN IF NOT EXISTS "Resources" SMALLINT    NOT NULL DEFAULT 2,
         ADD COLUMN IF NOT EXISTS "Duration"  VARCHAR(30) NOT NULL DEFAULT '6 weeks',
         ADD COLUMN IF NOT EXISTS "Period"    VARCHAR(20) NOT NULL DEFAULT 'Demo month'""",
    """ALTER TABLE "Ideas" ADD COLUMN IF NOT EXISTS "DecisionRationale" VARCHAR(1000) NOT NULL DEFAULT ''""",
    """ALTER TABLE "Ideas" DROP CONSTRAINT IF EXISTS "CK_Ideas_Department",
         ADD CONSTRAINT "CK_Ideas_Department"
         CHECK ("Department" IN ('QA','Dev','DevOps','DBA','PMO','Admin','Finance','Product','Security','HR'))""",
    """ALTER TABLE "Ideas" DROP CONSTRAINT IF EXISTS "CK_Ideas_Status",
         ADD CONSTRAINT "CK_Ideas_Status"
         CHECK ("Status" IN ('Draft','Submitted','Under Review','Approved','Needs Revision','Rejected','Parked'))""",
    """ALTER TABLE "Comments" ALTER COLUMN "Role" TYPE VARCHAR(12)""",
    """ALTER TABLE "Comments" DROP CONSTRAINT IF EXISTS "CK_Comments_Role",
         ADD CONSTRAINT "CK_Comments_Role" CHECK ("Role" IN ('reviewer','author','contributor','ai'))""",
    """ALTER TABLE "IdeaEvents" DROP CONSTRAINT IF EXISTS "CK_IdeaEvents_Type",
         ADD CONSTRAINT "CK_IdeaEvents_Type" CHECK ("EventType" IN ('Drafted','Submitted','Edited','Evaluated','StatusChanged',
         'Commented','Linked','OverlapFlagged','MergeProposed','Merged','DeliveryUpdate','MilestoneDone','MilestoneAdded',
         'MetricUpdated','ProjectLinked'))""",
    """ALTER TABLE "Projects"
         ADD COLUMN IF NOT EXISTS "Description"    VARCHAR(2000) NOT NULL DEFAULT '',
         ADD COLUMN IF NOT EXISTS "Health"         VARCHAR(10)   NOT NULL DEFAULT 'On Track',
         ADD COLUMN IF NOT EXISTS "TargetDate"     DATE          NULL,
         ADD COLUMN IF NOT EXISTS "BudgetSpent"    NUMERIC(12,2) NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS "SuccessMetrics" VARCHAR(1000) NOT NULL DEFAULT ''""",
    """ALTER TABLE "Projects" DROP CONSTRAINT IF EXISTS "CK_Projects_Health",
         ADD CONSTRAINT "CK_Projects_Health" CHECK ("Health" IN ('On Track','At Risk','Delayed'))""",
    """ALTER TABLE "Projects" DROP CONSTRAINT IF EXISTS "CK_Projects_Costs",
         ADD CONSTRAINT "CK_Projects_Costs" CHECK ("LaborCost" >= 0 AND "InfraCost" >= 0 AND "ToolingCost" >= 0
         AND "ContingencyCost" >= 0 AND "BudgetSpent" >= 0)""",
)

REPEATABLE_PART = "-- Everything from here on is also run"

# Raise this whenever schema_postgres.sql or UPGRADES change: a database below it is upgraded on the next start.
# (Upgrades take table locks, so they run only when needed, not on every start.)
SCHEMA_VERSION = 2


def _schema() -> str:
    return Path(__file__).with_name("schema_postgres.sql").read_text(encoding="utf-8")


def _version(conn) -> int:
    conn.exec_driver_sql('''CREATE TABLE IF NOT EXISTS "SchemaInfo" ("Version" INT NOT NULL)''')
    conn.exec_driver_sql('''ALTER TABLE "SchemaInfo" ENABLE ROW LEVEL SECURITY''')
    return conn.exec_driver_sql('''SELECT max("Version") FROM "SchemaInfo"''').scalar() or 0


def _set_version(conn) -> None:
    conn.exec_driver_sql('''DELETE FROM "SchemaInfo"''')
    conn.exec_driver_sql(f'''INSERT INTO "SchemaInfo" ("Version") VALUES ({SCHEMA_VERSION})''')


def create_tables() -> None:
    """A new database gets the whole schema. An older one gets the tables added since (CREATE ... IF NOT EXISTS),
    the UPGRADES, and Row Level Security on every table."""
    text = _schema()
    with engine.begin() as conn:
        if not inspect(conn).has_table("Users"):
            conn.exec_driver_sql(text)
            _version(conn)
            _set_version(conn)
            log.info("Created the IdeaSphere tables.")
            return
        if _version(conn) >= SCHEMA_VERSION:
            return
        conn.exec_driver_sql(text[text.index(REPEATABLE_PART):])
        for sql in UPGRADES:
            conn.exec_driver_sql(sql)
        _set_version(conn)
        log.info("Upgraded the IdeaSphere tables to schema version %s.", SCHEMA_VERSION)


def create_starting_accounts() -> None:
    with SessionLocal() as s:
        for name, role, env in STARTING_ACCOUNTS:
            password = os.getenv(env, "").strip()
            if not password:
                continue
            if s.scalar(select(User).where(func.lower(User.name) == name.lower())) is None:
                s.add(User(name=name, role=role, password_hash=hash_password(password), is_active=True))
                log.info("Created the %s account.", name)
        s.commit()


def init_database() -> None:
    create_tables()
    create_starting_accounts()
