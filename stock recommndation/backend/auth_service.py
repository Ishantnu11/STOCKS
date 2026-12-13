"""
Authentication & User Profile Service backed by SQLite SQL database (`database.py`).
- PBKDF2-SHA256 salted password hashes stored in SQL `users` table
- Signed HMAC-SHA256 session tokens
- Per-user `risk_score`, `quiz_answers`, `portfolio`, and `watchlist` stored in `user_profiles` table
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from typing import Any, Dict, List, Optional

import database as db

TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7  # 7 days
_AUTH_SECRET = os.getenv("AUTH_SECRET", "indiastocks-ai-hmac-secret-2026").encode("utf-8")


def _hash_password(password: str, salt: Optional[str] = None) -> str:
    salt_hex = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_hex.encode("utf-8"), 120_000)
    return f"{salt_hex}${dk.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, expected_hex = stored.split("$", 1)
        computed = _hash_password(password, salt_hex).split("$", 1)[1]
        return hmac.compare_digest(computed, expected_hex)
    except Exception:
        return False


def issue_token(user: Dict[str, Any]) -> str:
    payload = {
        "sub": user["id"],
        "name": user["name"],
        "email": user["email"],
        "role": user.get("role", "trader"),
        "exp": int(time.time()) + TOKEN_TTL_SECONDS,
    }
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(_AUTH_SECRET, b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def verify_token(token: str) -> Optional[Dict[str, Any]]:
    if not token or "." not in token:
        return None
    try:
        b64, sig = token.split(".", 1)
        expected_sig = hmac.new(_AUTH_SECRET, b64.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected_sig):
            return None
        padded = b64 + "=" * (-len(b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return {
            "id": payload["sub"],
            "name": payload["name"],
            "email": payload["email"],
            "role": payload.get("role", "trader"),
        }
    except Exception:
        return None


def ensure_user_exists(user: Dict[str, Any]) -> None:
    """Guarantee foreign-key parent row exists (handles ephemeral serverless /tmp DB resets)."""
    uid = user["id"]
    now = int(time.time())
    with db.get_conn() as conn:
        row = conn.execute("SELECT id FROM users WHERE id = ?", (uid,)).fetchone()
        if not row:
            conn.execute(
                """
                INSERT OR IGNORE INTO users (id, name, email, password_hash, role, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (uid, user.get("name", "Trader"), user.get("email", f"{uid}@indiastocks.ai").lower(), _hash_password(secrets.token_hex(8)), user.get("role", "trader"), now),
            )
        conn.execute(
            """
            INSERT OR IGNORE INTO user_profiles (user_id, risk_score, quiz_answers_json, portfolio_json, watchlist_json, updated_at)
            VALUES (?, NULL, '{}', '[]', NULL, ?)
            """,
            (uid, now),
        )


def _has_number_series(password: str) -> bool:
    """Detect sequential (e.g. 123, 789, 321) or repeated (e.g. 111, 000) 3+ digit runs."""
    for i in range(len(password) - 2):
        a, b, c = password[i], password[i + 1], password[i + 2]
        if a.isdigit() and b.isdigit() and c.isdigit():
            da, db_, dc = int(a), int(b), int(c)
            if (db_ - da == 1 and dc - db_ == 1) or (db_ - da == -1 and dc - db_ == -1) or (da == db_ == dc):
                return True
    return False


def validate_password_policy(password: str, email: str = "") -> None:
    if not password or len(password) <= 6:
        raise ValueError("Password length must be more than 6 characters (7+ chars).")
    if not any(ch.isupper() for ch in password):
        raise ValueError("Password must contain at least 1 uppercase letter (A-Z).")
    if not any(not ch.isalnum() for ch in password):
        raise ValueError("Password must contain at least 1 special/unique character (e.g. ! @ # $ % & *).")
    low_pass = password.lower()
    clean_email = (email or "").strip().lower()
    if clean_email:
        local_part = clean_email.split("@")[0]
        if clean_email in low_pass or (len(local_part) >= 3 and local_part in low_pass):
            raise ValueError("Password must not contain your email ID.")
    if _has_number_series(password):
        raise ValueError("Password must not contain number series (like 123, 987, or 111).")


def register_user(name: str, email: str, password: str) -> Dict[str, Any]:
    clean_name = (name or "").strip()
    clean_email = (email or "").strip().lower()
    if len(clean_name) < 2:
        raise ValueError("Please enter your full name (at least 2 characters).")
    if "@" not in clean_email or "." not in clean_email.split("@")[-1]:
        raise ValueError("Please enter a valid email address.")
    validate_password_policy(password, clean_email)

    now = int(time.time())
    pwd_hash = _hash_password(password)

    with db.get_conn() as conn:
        existing = conn.execute("SELECT id FROM users WHERE LOWER(email) = ?", (clean_email,)).fetchone()
        if existing:
            raise ValueError("An account with this email already exists. Please sign in.")
        cnt = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()["cnt"]
        uid = f"U-{cnt + 1:04d}"
        while conn.execute("SELECT 1 FROM users WHERE id = ?", (uid,)).fetchone():
            cnt += 1
            uid = f"U-{cnt + 1:04d}"

        conn.execute(
            "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'trader', ?)",
            (uid, clean_name, clean_email, pwd_hash, now),
        )
        conn.execute(
            "INSERT INTO user_profiles (user_id, risk_score, quiz_answers_json, portfolio_json, watchlist_json, updated_at) VALUES (?, NULL, '{}', '[]', NULL, ?)",
            (uid, now),
        )

    public_user = {"id": uid, "name": clean_name, "email": clean_email, "role": "trader"}
    return {"user": public_user, "token": issue_token(public_user)}


def authenticate_user(email: str, password: str) -> Dict[str, Any]:
    clean_email = (email or "").strip().lower()
    if not clean_email or not password:
        raise ValueError("Email and password are required.")

    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT id, name, email, password_hash, role FROM users WHERE LOWER(email) = ?",
            (clean_email,),
        ).fetchone()
        if not row or not _verify_password(password, row["password_hash"]):
            raise ValueError("Invalid email or password.")
        public_user = {
            "id": row["id"],
            "name": row["name"],
            "email": row["email"],
            "role": row["role"],
        }
    return {"user": public_user, "token": issue_token(public_user)}


def demo_login() -> Dict[str, Any]:
    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT id, name, email, role FROM users WHERE LOWER(email) = ?",
            ("trader@indiastocks.ai",),
        ).fetchone()
    if row:
        demo = {"id": row["id"], "name": row["name"], "email": row["email"], "role": row["role"]}
    else:
        demo = {"id": "U-0001", "name": "Demo Trader", "email": "trader@indiastocks.ai", "role": "trader"}
    return {"user": demo, "token": issue_token(demo)}


def get_user_data(user: Dict[str, Any]) -> Dict[str, Any]:
    ensure_user_exists(user)
    uid = user["id"]
    with db.get_conn() as conn:
        row = conn.execute(
            "SELECT risk_score, quiz_answers_json, portfolio_json, watchlist_json, updated_at FROM user_profiles WHERE user_id = ?",
            (uid,),
        ).fetchone()
    if not row:
        return {"risk_score": None, "quiz_answers": {}, "portfolio": [], "watchlist": None, "updated_at": 0}
    return {
        "risk_score": row["risk_score"],
        "quiz_answers": json.loads(row["quiz_answers_json"] or "{}"),
        "portfolio": json.loads(row["portfolio_json"] or "[]"),
        "watchlist": json.loads(row["watchlist_json"]) if row["watchlist_json"] is not None else None,
        "updated_at": row["updated_at"],
    }


def save_user_data(
    user: Dict[str, Any],
    risk_score: Optional[int] = None,
    quiz_answers: Optional[Dict[str, Any]] = None,
    portfolio: Optional[List[Dict[str, Any]]] = None,
    watchlist: Optional[List[Dict[str, Any]]] = None,
    update_risk: bool = False,
    update_quiz: bool = False,
    update_portfolio: bool = False,
    update_watchlist: bool = False,
) -> Dict[str, Any]:
    ensure_user_exists(user)
    uid = user["id"]
    now = int(time.time())
    with db.get_conn() as conn:
        current = conn.execute(
            "SELECT risk_score, quiz_answers_json, portfolio_json, watchlist_json FROM user_profiles WHERE user_id = ?",
            (uid,),
        ).fetchone()

        new_risk = risk_score if update_risk else (current["risk_score"] if current else None)
        new_quiz = json.dumps(quiz_answers if quiz_answers is not None else {}, ensure_ascii=False) if update_quiz else (current["quiz_answers_json"] if current else "{}")
        new_port = json.dumps(portfolio if portfolio is not None else [], ensure_ascii=False) if update_portfolio else (current["portfolio_json"] if current else "[]")
        new_watch = json.dumps(watchlist, ensure_ascii=False) if update_watchlist and watchlist is not None else (current["watchlist_json"] if current else None)

        conn.execute(
            """
            UPDATE user_profiles
            SET risk_score = ?, quiz_answers_json = ?, portfolio_json = ?, watchlist_json = ?, updated_at = ?
            WHERE user_id = ?
            """,
            (new_risk, new_quiz, new_port, new_watch, now, uid),
        )
    return get_user_data(user)
