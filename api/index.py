"""Vercel serverless entry point."""
import os
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

if os.getenv("VERCEL") and not os.getenv("DATABASE_URL"):
    os.environ.setdefault("DB_PATH", "/tmp/tasks.db")

from main import app  # noqa: E402,F401
