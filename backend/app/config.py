"""Settings, read once from the environment."""

import os
from pathlib import Path

REDIS_URL = os.environ.get("CNVX_REDIS_URL", "redis://127.0.0.1:6379/0")
# Per-job folders live here: tmp/cnvx/{job_id}/ at the repository root.
WORKDIR = Path(
    os.environ.get("CNVX_WORKDIR", Path(__file__).parents[2] / "tmp" / "cnvx")
)
MAX_UPLOAD = int(os.environ.get("CNVX_MAX_UPLOAD_MB", "500")) * 1024 * 1024
JOB_TTL = int(os.environ.get("CNVX_JOB_TTL_SECONDS", "3600"))  # after it finishes
JOB_TIMEOUT = 1800  # a single conversion or download
MAX_JOBS = int(os.environ.get("CNVX_MAX_JOBS", "2"))  # CPU heavy, so few at once
