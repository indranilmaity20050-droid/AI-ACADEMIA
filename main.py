import asyncio
import hashlib
import hmac
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal, Optional

import jwt
from fastapi import Depends, FastAPI, HTTPException, WebSocket
from fastapi.responses import FileResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, field_validator

from rbac import PERMISSIONS, can, can_modify_task

SECRET = os.getenv("JWT_SECRET", "dev-secret-change-me")
DB_PATH = os.getenv("DB_PATH", str(Path(__file__).with_name("tasks.db")))
LOGIN_RECORD_RETENTION_DAYS = 30
PROJECT_DIR = Path(__file__).resolve().parent
FRONTEND = PROJECT_DIR.parent / "frontend"
if not FRONTEND.is_dir():
    FRONTEND = PROJECT_DIR

# ---------------------------------------------------------------- database
def _conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def query(sql, args=(), one=False):
    conn = _conn()
    try:
        rows = conn.execute(sql, args).fetchall()
    finally:
        conn.close()
    return (rows[0] if rows else None) if one else rows


def execute(sql, args=()):
    conn = _conn()
    try:
        cur = conn.execute(sql, args)
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def init_db():
    conn = _conn()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS users(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member',
            reset_code_hash TEXT);
        CREATE TABLE IF NOT EXISTS tasks(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'todo',
            priority TEXT NOT NULL DEFAULT 'medium',
            created_by INTEGER NOT NULL REFERENCES users(id),
            assignee_id INTEGER REFERENCES users(id),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS login_sessions(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id),
            role TEXT NOT NULL,
            token_id TEXT NOT NULL UNIQUE,
            login_at TEXT NOT NULL,
            logout_at TEXT,
            expires_at TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS idx_login_sessions_login_at
            ON login_sessions(login_at DESC);
        """
    )
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
    if "reset_code_hash" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN reset_code_hash TEXT")
    conn.commit()
    conn.close()


init_db()


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def purge_expired_login_records():
    cutoff = (datetime.now(timezone.utc) - timedelta(days=LOGIN_RECORD_RETENTION_DAYS)).isoformat(timespec="seconds")
    execute("DELETE FROM login_sessions WHERE login_at < ?", (cutoff,))


async def cleanup_login_records():
    while True:
        await asyncio.sleep(60 * 60)
        purge_expired_login_records()


@asynccontextmanager
async def lifespan(_: FastAPI):
    purge_expired_login_records()
    cleanup_task = asyncio.create_task(cleanup_login_records())
    try:
        yield
    finally:
        cleanup_task.cancel()
        try:
            await cleanup_task
        except asyncio.CancelledError:
            pass


# ---------------------------------------------------------------- auth
def hash_pw(password: str, salt: Optional[str] = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 200_000)
    return f"{salt}${digest.hex()}"


def verify_pw(password: str, stored: str) -> bool:
    return hmac.compare_digest(hash_pw(password, stored.split("$")[0]), stored)


def make_token(user_id: int, token_id: str, expires_at: int) -> str:
    payload = {"sub": str(user_id), "jti": token_id, "exp": expires_at}
    return jwt.encode(payload, SECRET, algorithm="HS256")


def user_from_token(token: str) -> Optional[dict]:
    """Role is read from the DB on every call, so role changes apply instantly."""
    try:
        uid = int(jwt.decode(token, SECRET, algorithms=["HS256"])["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        return None
    row = query("SELECT id, username, role FROM users WHERE id=?", (uid,), one=True)
    return dict(row) if row else None


bearer = HTTPBearer(auto_error=False)


def current_user(creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer)) -> dict:
    user = user_from_token(creds.credentials) if creds else None
    if not user:
        raise HTTPException(401, "Sign in to continue")
    return user


def require(permission: str):
    def dependency(user: dict = Depends(current_user)) -> dict:
        if not can(user["role"], permission):
            raise HTTPException(403, f"The {user['role']} role can't do this")
        return user
    return dependency


def public_user(user: dict) -> dict:
    return {**user, "permissions": sorted(PERMISSIONS[user["role"]])}

# ---------------------------------------------------------------- websocket hub
class Hub:
    def __init__(self):
        self.conns: dict[WebSocket, dict] = {}

    async def connect(self, ws: WebSocket, user: dict):
        await ws.accept()
        self.conns[ws] = user
        await self.presence()

    async def disconnect(self, ws: WebSocket):
        self.conns.pop(ws, None)
        await self.presence()

    def online(self):
        unique = {u["id"]: u for u in self.conns.values()}
        return sorted(unique.values(), key=lambda u: u["username"])

    async def broadcast(self, message: dict, only_user: Optional[int] = None):
        dead = []
        for ws, user in list(self.conns.items()):
            if only_user is not None and user["id"] != only_user:
                continue
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.conns.pop(ws, None)

    async def presence(self):
        await self.broadcast({"type": "presence", "users": self.online()})

    def set_role(self, user_id: int, role: str):
        for user in self.conns.values():
            if user["id"] == user_id:
                user["role"] = role


hub = Hub()

# ---------------------------------------------------------------- schemas
Status = Literal["todo", "in_progress", "done"]
Priority = Literal["low", "medium", "high"]


class Credentials(BaseModel):
    # Gmail-format email as the login name; any simple password of 4+ characters.
    username: str = Field(
        min_length=11,
        max_length=254,
        pattern=r"^[a-z0-9._%+-]+@gmail\.com$",
    )
    password: str = Field(min_length=4, max_length=128)

    @field_validator("username", mode="before")
    @classmethod
    def normalize_email(cls, v):
        return v.strip().lower() if isinstance(v, str) else v


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    description: str = Field("", max_length=2000)
    status: Status = "todo"
    priority: Priority = "medium"
    assignee_id: Optional[int] = None


class TaskPatch(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=120)
    description: Optional[str] = Field(None, max_length=2000)
    status: Optional[Status] = None
    priority: Optional[Priority] = None
    assignee_id: Optional[int] = None


class RoleIn(BaseModel):
    role: Literal["admin", "manager", "member", "viewer"]


class ResetPasswordIn(BaseModel):
    username: str = Field(
        min_length=11,
        max_length=254,
        pattern=r"^[a-z0-9._%+-]+@gmail\.com$",
    )
    code: str = Field(min_length=6, max_length=12)
    new_password: str = Field(min_length=4, max_length=128)

    @field_validator("username", mode="before")
    @classmethod
    def normalize_email(cls, v):
        return v.strip().lower() if isinstance(v, str) else v

    @field_validator("code", mode="before")
    @classmethod
    def normalize_code(cls, v):
        return v.strip().upper() if isinstance(v, str) else v

# ---------------------------------------------------------------- app
app = FastAPI(title="ToDozy", lifespan=lifespan)

TASK_SQL = """SELECT t.*, c.username AS creator_name, a.username AS assignee_name
              FROM tasks t JOIN users c ON c.id = t.created_by
              LEFT JOIN users a ON a.id = t.assignee_id"""


def get_task(task_id: int) -> Optional[dict]:
    row = query(TASK_SQL + " WHERE t.id=?", (task_id,), one=True)
    return dict(row) if row else None


def ensure_user(user_id: int):
    if not query("SELECT 1 FROM users WHERE id=?", (user_id,), one=True):
        raise HTTPException(404, "That assignee doesn't exist")


def auth_response(user_id: int) -> dict:
    user = dict(query("SELECT id, username, role FROM users WHERE id=?", (user_id,), one=True))
    token_id = secrets.token_urlsafe(24)
    expires_at = int(time.time()) + 12 * 3600
    login_at = now()
    expires_at_iso = datetime.fromtimestamp(expires_at, timezone.utc).isoformat(timespec="seconds")
    execute(
        """INSERT INTO login_sessions(user_id, role, token_id, login_at, expires_at)
           VALUES(?,?,?,?,?)""",
        (user_id, user["role"], token_id, login_at, expires_at_iso),
    )
    return {
        "token": make_token(user_id, token_id, expires_at),
        "user": public_user(user),
        "login_at": login_at,
    }


@app.post("/api/auth/register", status_code=201)
async def register(body: Credentials):
    first = query("SELECT COUNT(*) AS n FROM users", one=True)["n"] == 0
    try:
        uid = execute(
            "INSERT INTO users(username, password_hash, role) VALUES(?,?,?)",
            (body.username, hash_pw(body.password), "admin" if first else "member"),
        )
    except sqlite3.IntegrityError:
        raise HTTPException(409, "That username is taken")
    await hub.broadcast({"type": "users_changed"})
    return auth_response(uid)


@app.post("/api/auth/login")
def login(body: Credentials):
    row = query("SELECT id, password_hash FROM users WHERE username=?", (body.username,), one=True)
    if not row or not verify_pw(body.password, row["password_hash"]):
        raise HTTPException(401, "Wrong username or password")
    return auth_response(row["id"])


@app.post("/api/auth/logout")
def logout(
    creds: Optional[HTTPAuthorizationCredentials] = Depends(bearer),
    _: dict = Depends(current_user),
):
    claims = jwt.decode(creds.credentials, SECRET, algorithms=["HS256"])
    token_id = claims.get("jti")
    if token_id:
        execute(
            "UPDATE login_sessions SET logout_at=? WHERE token_id=? AND logout_at IS NULL",
            (now(), token_id),
        )
    return {"ok": True}


@app.get("/api/admin/login-records")
def login_records(_: dict = Depends(require("user:manage"))):
    purge_expired_login_records()
    return [
        dict(row)
        for row in query(
            """SELECT s.id, u.username, s.role, s.login_at, s.logout_at
               FROM login_sessions s
               JOIN users u ON u.id=s.user_id
               WHERE s.role IN ('manager', 'viewer', 'member')
               ORDER BY s.login_at DESC, s.id DESC"""
        )
    ]


@app.post("/api/auth/reset-password")
def reset_password(body: ResetPasswordIn):
    row = query("SELECT id, reset_code_hash FROM users WHERE username=?", (body.username,), one=True)
    if not row or not row["reset_code_hash"] or not verify_pw(body.code, row["reset_code_hash"]):
        raise HTTPException(401, "Invalid email or reset code")
    execute(
        "UPDATE users SET password_hash=?, reset_code_hash=NULL WHERE id=?",
        (hash_pw(body.new_password), row["id"]),
    )
    return {"ok": True}


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return public_user(user)


@app.get("/api/users")
def list_users(_: dict = Depends(require("task:assign"))):
    return [dict(r) for r in query("SELECT id, username, role FROM users ORDER BY username")]


@app.patch("/api/users/{user_id}/role")
async def set_role(user_id: int, body: RoleIn, admin: dict = Depends(require("user:manage"))):
    if user_id == admin["id"]:
        raise HTTPException(400, "You can't change your own role")
    ensure_user(user_id)
    execute("UPDATE users SET role=? WHERE id=?", (body.role, user_id))
    hub.set_role(user_id, body.role)
    await hub.broadcast({"type": "role_changed", "role": body.role}, only_user=user_id)
    await hub.broadcast({"type": "users_changed"})
    await hub.presence()
    return {"id": user_id, "role": body.role}


@app.post("/api/users/{user_id}/reset-code")
def create_reset_code(user_id: int, admin: dict = Depends(require("user:manage"))):
    if user_id == admin["id"]:
        raise HTTPException(400, "You can't issue a reset code for yourself")
    ensure_user(user_id)
    code = secrets.token_hex(3).upper()
    execute("UPDATE users SET reset_code_hash=? WHERE id=?", (hash_pw(code), user_id))
    return {"id": user_id, "code": code}


@app.get("/api/tasks")
def list_tasks(_: dict = Depends(require("task:read"))):
    return [dict(r) for r in query(TASK_SQL + " ORDER BY t.updated_at DESC")]


@app.post("/api/tasks", status_code=201)
async def create_task(body: TaskIn, user: dict = Depends(require("task:create"))):
    if body.assignee_id is not None:
        if not can(user["role"], "task:assign"):
            raise HTTPException(403, "Only managers and admins can assign tasks")
        ensure_user(body.assignee_id)
    ts = now()
    task_id = execute(
        """INSERT INTO tasks(title, description, status, priority, created_by,
           assignee_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)""",
        (body.title, body.description, body.status, body.priority, user["id"], body.assignee_id, ts, ts),
    )
    task = get_task(task_id)
    await hub.broadcast({"type": "task_created", "task": task, "by": user["username"]})
    return task


@app.patch("/api/tasks/{task_id}")
async def update_task(task_id: int, body: TaskPatch, user: dict = Depends(current_user)):
    task = get_task(task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    if not can_modify_task(user, task, "update"):
        raise HTTPException(403, "You can only edit tasks you created or are assigned to")
    changes = {k: v for k, v in body.model_dump(exclude_unset=True).items()
               if v is not None or k == "assignee_id"}
    if "assignee_id" in changes:
        if not can(user["role"], "task:assign"):
            raise HTTPException(403, "Only managers and admins can assign tasks")
        if changes["assignee_id"] is not None:
            ensure_user(changes["assignee_id"])
    if changes:
        sets = ", ".join(f"{k}=?" for k in changes)  # keys come from the schema, not the client
        execute(f"UPDATE tasks SET {sets}, updated_at=? WHERE id=?", (*changes.values(), now(), task_id))
        task = get_task(task_id)
        await hub.broadcast({"type": "task_updated", "task": task, "by": user["username"]})
    return task


@app.delete("/api/tasks/{task_id}")
async def delete_task(task_id: int, user: dict = Depends(current_user)):
    task = get_task(task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    if not can_modify_task(user, task, "delete"):
        raise HTTPException(403, "You can only delete tasks you created")
    execute("DELETE FROM tasks WHERE id=?", (task_id,))
    await hub.broadcast({"type": "task_deleted", "id": task_id, "title": task["title"], "by": user["username"]})
    return {"ok": True}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket, token: str = ""):
    user = user_from_token(token)
    if not user or not can(user["role"], "task:read"):
        await ws.close(code=4401)
        return
    await hub.connect(ws, user)
    try:
        while True:
            msg = await ws.receive_json()
            if msg.get("type") == "ping":
                await ws.send_json({"type": "pong"})
    except Exception:
        pass
    finally:
        await hub.disconnect(ws)


@app.get("/", include_in_schema=False)
def frontend_index():
    return FileResponse(FRONTEND / "index.html")


@app.get("/{asset_name}", include_in_schema=False)
def frontend_asset(asset_name: Literal["app.js", "style.css", "bg3d.js"]):
    return FileResponse(FRONTEND / asset_name)
