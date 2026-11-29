# ToDozy: real-time task manager

FastAPI backend, WebSocket live updates, role-based access control, plain HTML/CSS/JS frontend.

## Run

Run these commands from the project directory in PowerShell:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:JWT_SECRET = "change-me"
python -m uvicorn main:app --reload
```

For a locked Python 3.12 environment, install uv and run:

```powershell
uv python install 3.12
uv venv --python 3.12
.\.venv\Scripts\Activate.ps1
uv sync --active --no-dev --link-mode hardlink --locked --no-editable
```

Open http://localhost:8000. Do not open `index.html` directly; the frontend and API need to be served from the same origin.
Open it in two browsers (or one normal and one private window) to watch changes sync live.

The first account you register becomes **admin**. Everyone after is a **member**.
Sign in with a Gmail-format address such as `alex@gmail.com` (it only has to look like one; no real Gmail account is needed). The password is simple: any 4 or more characters, no uppercase or symbol rules.
If you ran an earlier version, delete `tasks.db` once so old non-Gmail usernames don't linger.
Admins change roles from "Team & roles", and the change applies instantly, even to open sessions.
Admins can use "Record & time" to review member, manager, and viewer sign-in times, sign-out times, and session durations. Records begin with logins after this feature is installed and are automatically deleted after 30 days.

## Roles

| Permission            | admin | manager | member        | viewer |
|-----------------------|:-----:|:-------:|:-------------:|:------:|
| View tasks            | yes   | yes     | yes           | yes    |
| Create tasks          | yes   | yes     | yes           | no     |
| Assign tasks          | yes   | yes     | no            | no     |
| Edit tasks            | any   | any     | created/assigned | no  |
| Delete tasks          | any   | any     | created       | no     |
| Change user roles     | yes   | no      | no            | no     |

Permissions live in `rbac.py`. The server enforces them on every request. The frontend only mirrors them to hide controls.

## How real time works

1. The client opens `ws://host/ws?token=<JWT>`. The server validates the token before accepting.
2. REST calls (`POST/PATCH/DELETE /api/tasks`) write to SQLite, then the `Hub` broadcasts `task_created`, `task_updated` or `task_deleted` to every connected client.
3. Presence (who is online) and `role_changed` events use the same socket.
4. On disconnect the client reconnects with backoff and re-fetches tasks to catch up.

## Layout

The API (`main.py`), permissions (`rbac.py`), dependency list, and frontend files are in the project directory. When a sibling `frontend/` directory exists, the server serves frontend assets from there instead.

## Database

The app uses SQLite by default for local development. Set `DATABASE_URL` to a Neon PostgreSQL connection string to use Neon; local runs load it from `.env` or `.env.local`. Keep the connection string secret and use Neon’s pooled connection string for serverless deployments.

## Before production

- Set a strong `JWT_SECRET` and serve over HTTPS (the client switches to `wss://` automatically).
- The JWT is passed in the WebSocket query string, so keep access logs private or move to a short-lived ticket.
- Swap SQLite for Postgres if you run more than one server process. The in-memory `Hub` is per process, so you would add Redis pub/sub for fan-out.
