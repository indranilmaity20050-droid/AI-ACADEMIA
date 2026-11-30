# ToDozy: real-time task manager

FastAPI backend, WebSocket live updates, role-based access control, and a plain HTML/CSS/JS frontend.

## Run locally

From the project directory in PowerShell:

```powershell
py -m venv server\.venv
.\server\.venv\Scripts\Activate.ps1
pip install -r server\requirements.txt
```

Set `DATABASE_URL` to your Neon PostgreSQL connection string and `SECRET_KEY` in `server/.env`. Keep these values private. Start the backend and frontend in separate terminals:

```powershell
python -m uvicorn server.main:app --reload --host 127.0.0.1 --port 8000
```

```powershell
py -m http.server 5500 --directory client
```

Open http://localhost:5500 for the frontend and http://localhost:8000/docs for the backend API docs. The client connects to the local backend automatically. The backend allows the local frontend origins and `https://todozy.vercel.app` by default.

For additional frontend origins, set `CORS_ORIGINS` in `server/.env` to a comma-separated list of exact origins (scheme and port, no paths); these are added to the defaults. If the backend is hosted separately from the local machine, set `window.TODOZY_BACKEND_URL` before loading `app.js` in `client/index.html` to its base URL.

The first account you register becomes **admin**. Later self-registered accounts start as **viewers**; admins can promote them to members or managers from "Team & roles".
Sign in with a Gmail-format address such as `alex@gmail.com` (it only has to look like one; no real Gmail account is needed). The password is simple: any 4 or more characters, no uppercase or symbol rules.
The client saves the session token and user profile in `localStorage`, validates saved tokens with `/api/me` on reload, and restores the dashboard without showing the sign-in form. JWTs expire after 30 days; explicit logout or an admin restriction invalidates the associated login session sooner.
Admins change roles from "Team & roles", and the change applies instantly, even to open sessions. Promotions are saved until acknowledged, so the celebratory popup also appears after an offline user's next sign-in.
Admins can use "New Requisition" to directly enroll a manager or member; each enrollment is recorded with its optional department/note.
Admins can use "Record & time" to inspect each member, manager, and viewer login session separately, with per-account entry numbers, login/logout times, durations, and account/date filters. Records begin with logins after this feature is installed and are automatically deleted after 30 days.
Admins can use "Status" to filter managers, members, and viewers by active or inactive session state and review the latest session. Expand a user to view every retained login/logout entry and daily login counts.
From "Status", admins can immediately sign out non-admin accounts, optionally apply an inactive cooldown, temporarily or indefinitely block access, or soft-delete an account. Timed restrictions expire automatically; admins can lift inactive/block/delete restrictions early. Deleted accounts and their login/task history remain stored, and restoring an account preserves its existing role.
Admins can use "Tasks Record" beside "New task" to review task creation, assignment, status-change, and deletion activity. Task assignment notifications are saved for assignees while offline and remain queued until acknowledged.

## Roles

| Permission            | admin | manager | member        | viewer |
|-----------------------|:-----:|:-------:|:-------------:|:------:|
| View tasks            | yes   | yes     | yes           | yes    |
| Create tasks          | yes   | yes     | yes           | yes    |
| Assign tasks          | yes   | yes     | no            | no     |
| Edit tasks            | any   | any     | created/assigned | no  |
| Delete tasks          | any   | any     | created       | no     |
| Change user roles     | yes   | no      | no            | no     |

Permissions live in `server/rbac.py`. The server enforces them on every request. The frontend only mirrors them to hide controls.

## How real time works

1. The client opens `ws://host/ws?token=<JWT>`. The server validates the token and its active login-session record before accepting.
2. REST calls (`POST/PATCH/DELETE /api/tasks`) write to Neon PostgreSQL, then the in-memory `Hub` broadcasts `task_created`, `task_updated` or `task_deleted` to connected clients. New and reassigned tasks also create persistent assignment notifications and send `task_assigned` to the assignee when online.
3. Presence, role changes, account revocation, and login/logout updates use the same socket. Admin session views refresh when a login or logout is recorded. Inactive, blocked, and deleted actions close active sessions and invalidate their tokens; blocked/deleted accounts and timed inactive cooldowns are rejected at login and on API access.
4. On disconnect the client reconnects with backoff and re-fetches tasks to catch up.

## Layout

- `client/`: static HTML, CSS, and JavaScript.
- `server/`: FastAPI application and role-based access control.
- `api/index.py`: Vercel serverless entry point.

## Database

The app uses Neon PostgreSQL only. It reads `DATABASE_URL` (or `NEON_DATABASE_URL`) from the process environment or `server/.env`, then creates the required tables and indexes on startup. Existing user tables are migrated to include account moderation, avatar, and pending task-assignment fields; task activity is backfilled into `task_audit_logs` when that log is first installed. Use Neon’s pooled connection string for serverless deployments. The former local `tasks.db` database is not used.

## Before production

- Set a strong `JWT_SECRET` and serve over HTTPS (the client switches to `wss://` automatically).
- The JWT is passed in the WebSocket query string, so keep access logs private or use short-lived WebSocket tickets. Persistent browser sessions use `localStorage`; serve the client only over HTTPS.
- The in-memory `Hub` is per process; multi-instance deployments need Redis pub/sub for WebSocket fan-out.
