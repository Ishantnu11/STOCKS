"""
Vercel Python Serverless Function entrypoint for IndiaStocks AI FastAPI backend.
Routes /api/*, /broker/*, /health, /docs, and /openapi.json to FastAPI.
"""
import os
import sys

os.environ.setdefault("VERCEL", "1")
if os.path.isdir("/tmp"):
    os.environ.setdefault("XDG_CACHE_HOME", "/tmp")
    os.environ.setdefault("MPLCONFIGDIR", "/tmp")

try:
    import yfinance as yf
    if os.path.isdir("/tmp"):
        yf.set_tz_cache_location("/tmp/py-yfinance")
except Exception:
    pass

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND_DIR = os.path.join(BASE_DIR, "backend")
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from main import app  # noqa: E402, F401
