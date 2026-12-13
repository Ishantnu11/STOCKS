"""
One-shot helper to copy existing local MySQL (`indiastocks_ai`) rows into a Cloud MySQL URL.
Usage:
    python migrate_local_to_cloud.py "mysql://user:pass@host:port/dbname?ssl-mode=REQUIRED"
"""
from __future__ import annotations

import os
import sys
from dotenv import load_dotenv
import pymysql
import pymysql.cursors

load_dotenv()

import database as db


def migrate(cloud_url: str) -> None:
    # 1. Read all rows from current local MySQL
    with db.get_conn() as local_conn:
        users = local_conn.execute("SELECT * FROM users").fetchall()
        profiles = local_conn.execute("SELECT * FROM user_profiles").fetchall()
        positions = local_conn.execute("SELECT * FROM paper_positions").fetchall()
        trades = local_conn.execute("SELECT * FROM paper_trades").fetchall()
        meta = local_conn.execute("SELECT * FROM app_meta").fetchall()

    print(f"Local MySQL rows: users={len(users)}, profiles={len(profiles)}, positions={len(positions)}, trades={len(trades)}")

    # 2. Initialize Cloud MySQL schema using target URL
    os.environ["MYSQL_URL"] = cloud_url.strip()
    db._MYSQL_INITIALIZED_SIG = ""
    db._ACTIVE_ENGINE = "uninitialized"
    db.init_db()
    if not db.is_mysql_active():
        raise RuntimeError(f"Could not connect to Cloud MySQL: {db._LAST_MYSQL_ERROR}")

    with db.get_conn() as cloud_conn:
        for r in users:
            cloud_conn.execute(
                "INSERT IGNORE INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (r["id"], r["name"], r["email"], r["password_hash"], r["role"], r["created_at"]),
            )
        for r in profiles:
            cloud_conn.execute(
                """
                INSERT INTO user_profiles (user_id, risk_score, quiz_answers_json, portfolio_json, watchlist_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    risk_score = COALESCE(VALUES(risk_score), risk_score),
                    quiz_answers_json = VALUES(quiz_answers_json),
                    portfolio_json = VALUES(portfolio_json),
                    watchlist_json = COALESCE(VALUES(watchlist_json), watchlist_json),
                    updated_at = VALUES(updated_at)
                """,
                (r["user_id"], r["risk_score"], r["quiz_answers_json"], r["portfolio_json"], r["watchlist_json"], r["updated_at"]),
            )
        for r in positions:
            cloud_conn.execute(
                "INSERT IGNORE INTO paper_positions (id, user_id, symbol, direction, qty, `entry`, `stop`, `target`, rr, note, status, opened_at, max_loss) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (r["id"], r["user_id"], r["symbol"], r["direction"], r["qty"], r["entry"], r["stop"], r["target"], r["rr"], r["note"], r["status"], r["opened_at"], r["max_loss"]),
            )
        for r in trades:
            cloud_conn.execute(
                "INSERT IGNORE INTO paper_trades (id, user_id, symbol, direction, qty, `entry`, `stop`, `target`, rr, note, status, opened_at, max_loss, exit_price, exit_reason, closed_at, realised_pnl, r_multiple) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (r["id"], r["user_id"], r["symbol"], r["direction"], r["qty"], r["entry"], r["stop"], r["target"], r["rr"], r["note"], r["status"], r["opened_at"], r["max_loss"], r["exit_price"], r["exit_reason"], r["closed_at"], r["realised_pnl"], r["r_multiple"]),
            )
        for r in meta:
            db.upsert_meta(cloud_conn, r["meta_key"], r["meta_value"])

    print("Cloud MySQL migration complete:", db.get_db_stats())


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python migrate_local_to_cloud.py <MYSQL_URL>")
        sys.exit(1)
    migrate(sys.argv[1])
