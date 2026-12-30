"""Run with Python 3, psycopg 3 and local PostgreSQL (incl. pgcrypto).

    python tools/check-receipt-repricing.py [--bindir <postgres-bin-folder>]

Starts and removes a private, temporary loopback-only cluster. Does not read
linked Supabase connection details or run against any existing database.
"""
import argparse
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
from tempfile import TemporaryDirectory

import psycopg

ROOT = Path(__file__).resolve().parents[1] / "supabase"
SUITE = Path(__file__).with_suffix(".sql")


def bootstrap(conn):
    conn.execute("""
        create role anon;
        create role authenticated;
        create role service_role bypassrls;
        create role supabase_admin;
        create schema extensions;
    """)
    # The repository's original ERP schema predates the timestamped migrations.
    files = [ROOT / "schema-core.sql"]
    ordered = re.findall(r"^\d+\. `(schema-rpc-.*?\.sql)`", (ROOT / "README.md").read_text("utf8"), re.M)
    files.extend(ROOT / item for item in ordered[:ordered.index("schema-rpc-18-cold-storage-public.sql") + 1])
    for migration in sorted((ROOT / "migrations").glob("*.sql")):
        if migration.name == "20260913090000_production_stock_rows.sql":
            files.extend(sorted(ROOT.glob("schema-rpc-3[45678]-*.sql")))
        files.append(migration)
    for path in files:
        try:
            with conn.transaction():
                conn.execute(path.read_text("utf-8-sig"))
        except psycopg.Error as error:
            raise RuntimeError(f"Local bootstrap failed at {path.name}") from error
    print(f"PASS: loaded {len(files)} local schema files")


def run(bindir):
    binary = Path(bindir).resolve()
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}

    def pg(name, *args):
        exe = binary / (name + (".exe" if os.name == "nt" else ""))
        subprocess.run([exe, *args], env=env, check=True, creationflags=flags, stdout=subprocess.DEVNULL)

    with TemporaryDirectory(prefix="erp-receipt-qa-") as tmp:
        data = Path(tmp) / "data"
        pw = Path(tmp) / "pw"
        password = secrets.token_hex(24)
        pw.write_text(password + "\n", encoding="ascii")
        pg("initdb", "-D", data, "--username=postgres", "--auth=scram-sha-256",
           "--pwfile=" + str(pw), "--encoding=UTF8", "--locale=C", "--no-sync")
        pw.unlink()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        params = dict(host="127.0.0.1", hostaddr="127.0.0.1", port=port, user="postgres",
                      password=password, sslmode="disable", autocommit=True, connect_timeout=5)
        try:
            pg("pg_ctl", "-D", data, "-o", f"-p {port} -h 127.0.0.1 -F", "-l", Path(tmp) / "pg.log", "-w", "start")
            with psycopg.connect(dbname="postgres", **params) as conn:
                conn.execute("create database receiptqa")
            with psycopg.connect(dbname="receiptqa", **params) as conn:
                bootstrap(conn)
                with conn.transaction(force_rollback=True):
                    conn.execute("set local plpgsql.check_asserts=on")
                    conn.execute(SUITE.read_text("utf-8-sig"))
                if conn.execute("select 1 from public.erp_users where login_id='costqa'").fetchone():
                    raise AssertionError("QA changes not rolled back")
                print("PASS: receipt cost corrections, production chain, work orders, sales and rollback")
        finally:
            if (data / "postmaster.pid").exists():
                pg("pg_ctl", "-D", data, "-w", "-m", "fast", "stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bindir", help="Directory containing initdb and pg_ctl")
    args = parser.parse_args()
    if not args.bindir and not shutil.which("initdb"):
        parser.error("Supply --bindir or add PostgreSQL to PATH")
    run(args.bindir or Path(shutil.which("initdb")).parent)
