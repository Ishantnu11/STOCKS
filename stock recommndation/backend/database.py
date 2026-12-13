"""
SQL Database Layer (MySQL 8.0 Primary via PyMySQL + Local Fallback)
Stores persistent user data in normalized relational tables:
  - users            (accounts & PBKDF2 password hashes)
  - user_profiles    (per-user risk_score, quiz_answers, portfolio, watchlist)
  - paper_positions  (open paper trades with immutable stop & target)
  - paper_trades     (closed paper trades, realised P&L & R-multiple)
  - app_meta         (sequence counters & schema metadata)

Configuration via environment variables (.env):
  - MYSQL_URL (or DATABASE_URL starting with mysql://)
  OR individual vars:
  - MYSQL_HOST (default 127.0.0.1)
  - MYSQL_PORT (default 3306)
  - MYSQL_USER (default root)
  - MYSQL_PASSWORD
  - MYSQL_DATABASE (default indiastocks_ai)
  - MYSQL_SSL (optional: true/false)
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterator, Optional
from urllib.parse import unquote, urlparse

try:
    import pymysql
    import pymysql.cursors
    PYMYSQL_AVAILABLE = True
except ImportError:
    PYMYSQL_AVAILABLE = False

logger = logging.getLogger(__name__)

_DB_LOCK = threading.RLock()
_ACTIVE_ENGINE: str = "uninitialized"
_LAST_MYSQL_ERROR: str = ""
_MYSQL_INITIALIZED_SIG: str = ""
_SQLITE_INITIALIZED_PATH: str = ""


def _build_ssl_dict() -> Dict[str, Any]:
    try:
        import certifi
        return {"ca": certifi.where()}
    except Exception:
        return {"ssl_disabled": False}


def _parse_mysql_config() -> Optional[Dict[str, Any]]:
    """Build PyMySQL connection kwargs if MySQL credentials or URL are configured."""
    if not PYMYSQL_AVAILABLE:
        return None

    url = (os.getenv("MYSQL_URL") or os.getenv("DATABASE_URL") or "").strip()
    if url.startswith("mysql"):
        parsed = urlparse(url)
        cfg: Dict[str, Any] = {
            "host": parsed.hostname or "127.0.0.1",
            "port": int(parsed.port or 3306),
            "user": unquote(parsed.username or "root"),
            "password": unquote(parsed.password or ""),
            "database": (parsed.path or "/indiastocks_ai").lstrip("/") or "indiastocks_ai",
        }
        low_url = url.lower()
        if (
            "ssl-mode=required" in low_url
            or "ssl=true" in low_url
            or any(h in low_url for h in ("aivencloud.com", "tidbcloud.com", "psdb.cloud", "ondigitalocean.com", "aws.com"))
            or os.getenv("MYSQL_SSL", "").lower() in ("1", "true", "yes")
        ):
            cfg["ssl"] = _build_ssl_dict()
        return cfg

    pwd = os.getenv("MYSQL_PASSWORD")
    force_no_pass = os.getenv("MYSQL_FORCE_NOPASS", "").lower() in ("1", "true", "yes")
    if pwd is None and not force_no_pass:
        return None

    cfg = {
        "host": os.getenv("MYSQL_HOST", "127.0.0.1").strip() or "127.0.0.1",
        "port": int(os.getenv("MYSQL_PORT", "3306") or "3306"),
        "user": os.getenv("MYSQL_USER", "root").strip() or "root",
        "password": pwd or "",
        "database": os.getenv("MYSQL_DATABASE", "indiastocks_ai").strip() or "indiastocks_ai",
    }
    if os.getenv("MYSQL_SSL", "").lower() in ("1", "true", "yes"):
        cfg["ssl"] = _build_ssl_dict()
    return cfg


def get_db_path() -> Path:
    env_path = os.getenv("SQLITE_DB_PATH", "").strip()
    if env_path:
        p = Path(env_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        return p
    if os.getenv("VERCEL") or os.getenv("AWS_LAMBDA_FUNCTION_NAME"):
        return Path("/tmp/indiastocks.db")
    data_dir = Path(__file__).resolve().parent / "data"
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        return data_dir / "indiastocks.db"
    except OSError:
        return Path("/tmp/indiastocks.db")


def _demo_hash() -> str:
    dk = hashlib.pbkdf2_hmac("sha256", b"India@2026", b"demo_salt_2026", 120_000)
    return f"demo_salt_2026${dk.hex()}"


class _CursorResult:
    def __init__(self, rows=None, first=None):
        self._rows = rows or []
        self._first = first

    def fetchone(self):
        return self._first

    def fetchall(self):
        return self._rows


class _UnifiedConn:
    """Thin adapter normalizing PyMySQL (DictCursor) and SQLite3 (dict rows) queries."""

    def __init__(self, raw_conn, engine: str):
        self.raw = raw_conn
        self.engine = engine

    def execute(self, sql: str, params: tuple = ()) -> _CursorResult:
        if self.engine == "mysql":
            adapted = sql.replace("?", "%s").replace("INSERT OR IGNORE", "INSERT IGNORE")
            with self.raw.cursor() as cur:
                cur.execute(adapted, params)
                rows = cur.fetchall() if cur.description else []
                first = rows[0] if rows else None
                return _CursorResult(rows=rows, first=first)
        else:
            cur = self.raw.execute(sql, params)
            rows = [dict(r) for r in cur.fetchall()] if cur.description else []
            first = rows[0] if rows else None
            return _CursorResult(rows=rows, first=first)


def is_mysql_active() -> bool:
    return _ACTIVE_ENGINE == "mysql"


def upsert_meta(conn: _UnifiedConn, key: str, value: str) -> None:
    if conn.engine == "mysql":
        conn.execute(
            "INSERT INTO app_meta (meta_key, meta_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE meta_value = VALUES(meta_value)",
            (key, value),
        )
    else:
        conn.execute(
            "INSERT INTO app_meta (meta_key, meta_value) VALUES (?, ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value",
            (key, value),
        )


def _init_mysql(cfg: Dict[str, Any]) -> bool:
    global _ACTIVE_ENGINE, _LAST_MYSQL_ERROR, _MYSQL_INITIALIZED_SIG
    sig = f"{cfg['host']}:{cfg['port']}/{cfg['user']}/{cfg['database']}"
    if _MYSQL_INITIALIZED_SIG == sig and _ACTIVE_ENGINE == "mysql":
        return True

    db_name = cfg["database"]
    connect_base = {
        "host": cfg["host"],
        "port": cfg["port"],
        "user": cfg["user"],
        "password": cfg["password"],
        "charset": "utf8mb4",
        "cursorclass": pymysql.cursors.DictCursor,
        "connect_timeout": 5,
        "autocommit": False,
    }
    if "ssl" in cfg:
        connect_base["ssl"] = cfg["ssl"]

    try:
        # 1. Best-effort CREATE DATABASE (some managed cloud hosts restrict global CREATE DATABASE when DB already exists)
        try:
            conn0 = pymysql.connect(**connect_base)
            try:
                with conn0.cursor() as cur:
                    cur.execute(f"CREATE DATABASE IF NOT EXISTS `{db_name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci")
                conn0.commit()
            finally:
                conn0.close()
        except Exception as create_exc:
            logger.debug(f"CREATE DATABASE skipped/handled ({create_exc}); connecting directly to `{db_name}`.")

        # 2. Connect to target database & create InnoDB tables
        conn = pymysql.connect(database=db_name, **connect_base)
        try:
            ddl_statements = [
                """
                CREATE TABLE IF NOT EXISTS users (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(120) NOT NULL,
                    email VARCHAR(190) NOT NULL UNIQUE,
                    password_hash VARCHAR(255) NOT NULL,
                    role VARCHAR(32) NOT NULL DEFAULT 'trader',
                    created_at BIGINT NOT NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """,
                """
                CREATE TABLE IF NOT EXISTS user_profiles (
                    user_id VARCHAR(32) PRIMARY KEY,
                    risk_score INT NULL,
                    quiz_answers_json LONGTEXT NOT NULL,
                    portfolio_json LONGTEXT NOT NULL,
                    watchlist_json LONGTEXT NULL,
                    updated_at BIGINT NOT NULL,
                    CONSTRAINT fk_profile_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """,
                """
                CREATE TABLE IF NOT EXISTS paper_positions (
                    id VARCHAR(32) PRIMARY KEY,
                    user_id VARCHAR(32) NOT NULL DEFAULT 'U-0001',
                    symbol VARCHAR(32) NOT NULL,
                    direction VARCHAR(16) NOT NULL,
                    qty DOUBLE NOT NULL,
                    `entry` DOUBLE NOT NULL,
                    `stop` DOUBLE NOT NULL,
                    `target` DOUBLE NOT NULL,
                    rr DOUBLE NOT NULL DEFAULT 0.0,
                    note TEXT NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'open',
                    opened_at VARCHAR(64) NOT NULL,
                    max_loss DOUBLE NOT NULL,
                    INDEX idx_pp_user (user_id, opened_at),
                    CONSTRAINT fk_pp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """,
                """
                CREATE TABLE IF NOT EXISTS paper_trades (
                    id VARCHAR(32) PRIMARY KEY,
                    user_id VARCHAR(32) NOT NULL DEFAULT 'U-0001',
                    symbol VARCHAR(32) NOT NULL,
                    direction VARCHAR(16) NOT NULL,
                    qty DOUBLE NOT NULL,
                    `entry` DOUBLE NOT NULL,
                    `stop` DOUBLE NOT NULL,
                    `target` DOUBLE NOT NULL,
                    rr DOUBLE NOT NULL DEFAULT 0.0,
                    note TEXT NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'closed',
                    opened_at VARCHAR(64) NOT NULL,
                    max_loss DOUBLE NOT NULL,
                    exit_price DOUBLE NOT NULL,
                    exit_reason VARCHAR(128) NOT NULL,
                    closed_at VARCHAR(64) NOT NULL,
                    realised_pnl DOUBLE NOT NULL,
                    r_multiple DOUBLE NOT NULL,
                    INDEX idx_pt_user (user_id, closed_at),
                    CONSTRAINT fk_pt_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """,
                """
                CREATE TABLE IF NOT EXISTS app_meta (
                    meta_key VARCHAR(64) PRIMARY KEY,
                    meta_value VARCHAR(255) NOT NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """,
            ]
            with conn.cursor() as cur:
                for stmt in ddl_statements:
                    cur.execute(stmt)

                now = int(time.time())
                cur.execute(
                    "INSERT IGNORE INTO users (id, name, email, password_hash, role, created_at) VALUES (%s, %s, %s, %s, 'trader', %s)",
                    ("U-0001", "Demo Trader", "trader@indiastocks.ai", _demo_hash(), now),
                )
                cur.execute(
                    "INSERT IGNORE INTO user_profiles (user_id, risk_score, quiz_answers_json, portfolio_json, watchlist_json, updated_at) VALUES (%s, NULL, '{}', '[]', NULL, %s)",
                    ("U-0001", now),
                )
                cur.execute(
                    "INSERT IGNORE INTO app_meta (meta_key, meta_value) VALUES ('schema_version', '1')",
                )

                # Migrate existing local SQLite rows into MySQL if present and MySQL tables are newly seeded
                sqlite_path = get_db_path()
                if sqlite_path.exists():
                    cur.execute("SELECT COUNT(*) AS c FROM users")
                    u_cnt = cur.fetchone()["c"]
                    cur.execute("SELECT COUNT(*) AS c FROM paper_positions")
                    p_cnt = cur.fetchone()["c"]
                    if u_cnt <= 1 and p_cnt == 0:
                        _migrate_sqlite_to_mysql(sqlite_path, cur)

            conn.commit()
            _ACTIVE_ENGINE = "mysql"
            _LAST_MYSQL_ERROR = ""
            _MYSQL_INITIALIZED_SIG = sig
            logger.info(f"Connected to MySQL 8 database `{db_name}` at {cfg['host']}:{cfg['port']}")
            return True
        finally:
            conn.close()
    except Exception as exc:
        _LAST_MYSQL_ERROR = str(exc)
        logger.warning(f"MySQL connection failed ({exc}); falling back cleanly.")
        return False


def _migrate_sqlite_to_mysql(sqlite_path: Path, mysql_cur) -> None:
    try:
        sc = sqlite3.connect(str(sqlite_path))
        sc.row_factory = sqlite3.Row
        for r in sc.execute("SELECT * FROM users").fetchall():
            mysql_cur.execute(
                "INSERT IGNORE INTO users (id, name, email, password_hash, role, created_at) VALUES (%s, %s, %s, %s, %s, %s)",
                (r["id"], r["name"], r["email"], r["password_hash"], r["role"], r["created_at"]),
            )
        for r in sc.execute("SELECT * FROM user_profiles").fetchall():
            mysql_cur.execute(
                "INSERT IGNORE INTO user_profiles (user_id, risk_score, quiz_answers_json, portfolio_json, watchlist_json, updated_at) VALUES (%s, %s, %s, %s, %s, %s)",
                (r["user_id"], r["risk_score"], r["quiz_answers_json"], r["portfolio_json"], r["watchlist_json"], r["updated_at"]),
            )
        for r in sc.execute("SELECT * FROM paper_positions").fetchall():
            mysql_cur.execute(
                "INSERT IGNORE INTO paper_positions (id, user_id, symbol, direction, qty, `entry`, `stop`, `target`, rr, note, status, opened_at, max_loss) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (r["id"], r["user_id"], r["symbol"], r["direction"], r["qty"], r["entry"], r["stop"], r["target"], r["rr"], r["note"], r["status"], r["opened_at"], r["max_loss"]),
            )
        for r in sc.execute("SELECT * FROM paper_trades").fetchall():
            mysql_cur.execute(
                "INSERT IGNORE INTO paper_trades (id, user_id, symbol, direction, qty, `entry`, `stop`, `target`, rr, note, status, opened_at, max_loss, exit_price, exit_reason, closed_at, realised_pnl, r_multiple) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (r["id"], r["user_id"], r["symbol"], r["direction"], r["qty"], r["entry"], r["stop"], r["target"], r["rr"], r["note"], r["status"], r["opened_at"], r["max_loss"], r["exit_price"], r["exit_reason"], r["closed_at"], r["realised_pnl"], r["r_multiple"]),
            )
        sc.close()
    except Exception as exc:
        logger.debug(f"SQLite -> MySQL migration notice: {exc}")


def _init_sqlite() -> None:
    global _ACTIVE_ENGINE, _SQLITE_INITIALIZED_PATH
    db_path = get_db_path()
    if _SQLITE_INITIALIZED_PATH == str(db_path) and db_path.exists():
        _ACTIVE_ENGINE = "sqlite3"
        return

    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'trader',
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS user_profiles (
                user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                risk_score INTEGER,
                quiz_answers_json TEXT NOT NULL DEFAULT '{}',
                portfolio_json TEXT NOT NULL DEFAULT '[]',
                watchlist_json TEXT,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paper_positions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL DEFAULT 'U-0001' REFERENCES users(id) ON DELETE CASCADE,
                symbol TEXT NOT NULL,
                direction TEXT NOT NULL,
                qty REAL NOT NULL,
                entry REAL NOT NULL,
                stop REAL NOT NULL,
                target REAL NOT NULL,
                rr REAL NOT NULL DEFAULT 0.0,
                note TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'open',
                opened_at TEXT NOT NULL,
                max_loss REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paper_trades (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL DEFAULT 'U-0001' REFERENCES users(id) ON DELETE CASCADE,
                symbol TEXT NOT NULL,
                direction TEXT NOT NULL,
                qty REAL NOT NULL,
                entry REAL NOT NULL,
                stop REAL NOT NULL,
                target REAL NOT NULL,
                rr REAL NOT NULL DEFAULT 0.0,
                note TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'closed',
                opened_at TEXT NOT NULL,
                max_loss REAL NOT NULL,
                exit_price REAL NOT NULL,
                exit_reason TEXT NOT NULL,
                closed_at TEXT NOT NULL,
                realised_pnl REAL NOT NULL,
                r_multiple REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_meta (
                meta_key TEXT PRIMARY KEY,
                meta_value TEXT NOT NULL
            );
            """
        )
        # Migrate old (key, value) app_meta schema if present
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(app_meta)").fetchall()]
        if "key" in cols and "meta_key" not in cols:
            conn.executescript(
                """
                ALTER TABLE app_meta RENAME TO app_meta_old;
                CREATE TABLE app_meta (
                    meta_key TEXT PRIMARY KEY,
                    meta_value TEXT NOT NULL
                );
                INSERT OR IGNORE INTO app_meta (meta_key, meta_value) SELECT key, value FROM app_meta_old;
                DROP TABLE app_meta_old;
                """
            )

        now = int(time.time())
        conn.execute(
            "INSERT OR IGNORE INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'trader', ?)",
            ("U-0001", "Demo Trader", "trader@indiastocks.ai", _demo_hash(), now),
        )
        conn.execute(
            "INSERT OR IGNORE INTO user_profiles (user_id, risk_score, quiz_answers_json, portfolio_json, watchlist_json, updated_at) VALUES (?, NULL, '{}', '[]', NULL, ?)",
            ("U-0001", now),
        )
        conn.execute("INSERT OR IGNORE INTO app_meta (meta_key, meta_value) VALUES ('schema_version', '1')")
        conn.commit()
        _SQLITE_INITIALIZED_PATH = str(db_path)
        _ACTIVE_ENGINE = "sqlite3"
    finally:
        conn.close()


def init_db() -> None:
    global _LAST_MYSQL_ERROR
    with _DB_LOCK:
        cfg = _parse_mysql_config()
        if cfg is not None:
            if _init_mysql(cfg):
                return
        else:
            _LAST_MYSQL_ERROR = "MYSQL_PASSWORD or MYSQL_URL not set in backend/.env"
        _init_sqlite()


@contextmanager
def get_conn() -> Iterator[_UnifiedConn]:
    init_db()
    with _DB_LOCK:
        if _ACTIVE_ENGINE == "mysql":
            cfg = _parse_mysql_config()
            if cfg is not None:
                kwargs: Dict[str, Any] = {
                    "host": cfg["host"],
                    "port": cfg["port"],
                    "user": cfg["user"],
                    "password": cfg["password"],
                    "database": cfg["database"],
                    "charset": "utf8mb4",
                    "cursorclass": pymysql.cursors.DictCursor,
                    "connect_timeout": 5,
                    "autocommit": False,
                }
                if "ssl" in cfg:
                    kwargs["ssl"] = cfg["ssl"]
                raw = pymysql.connect(**kwargs)
                try:
                    yield _UnifiedConn(raw, "mysql")
                    raw.commit()
                except Exception:
                    raw.rollback()
                    raise
                finally:
                    raw.close()
                return

        db_path = get_db_path()
        raw = sqlite3.connect(str(db_path), timeout=15.0, check_same_thread=False)
        raw.row_factory = sqlite3.Row
        raw.execute("PRAGMA foreign_keys = ON;")
        try:
            yield _UnifiedConn(raw, "sqlite3")
            raw.commit()
        except Exception:
            raw.rollback()
            raise
        finally:
            raw.close()


def get_db_stats() -> dict:
    with get_conn() as conn:
        u_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()["cnt"]
        up_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM user_profiles").fetchone()["cnt"]
        pp_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM paper_positions").fetchone()["cnt"]
        pt_cnt = conn.execute("SELECT COUNT(*) AS cnt FROM paper_trades").fetchone()["cnt"]

    cfg = _parse_mysql_config()
    if _ACTIVE_ENGINE == "mysql" and cfg:
        return {
            "engine": "mysql",
            "host": cfg["host"],
            "port": cfg["port"],
            "database": cfg["database"],
            "user": cfg["user"],
            "tables": {
                "users": u_cnt,
                "user_profiles": up_cnt,
                "paper_positions": pp_cnt,
                "paper_trades": pt_cnt,
            },
        }
    return {
        "engine": "sqlite3",
        "mysql_status": _LAST_MYSQL_ERROR or "not configured",
        "path": str(get_db_path()),
        "tables": {
            "users": u_cnt,
            "user_profiles": up_cnt,
            "paper_positions": pp_cnt,
            "paper_trades": pt_cnt,
        },
    }
