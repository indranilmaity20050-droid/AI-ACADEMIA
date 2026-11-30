"""Role-based access control: one place that says who can do what."""

PERMISSIONS = {
    "admin": {
        "task:read", "task:create", "task:assign",
        "task:update_any", "task:delete_any", "user:manage",
    },
    "manager": {
        "task:read", "task:create", "task:assign",
        "task:update_any", "task:delete_any",
    },
    "member": {
        "task:read", "task:create",
        "task:update_own", "task:delete_own",
    },
    "viewer": {"task:read", "task:create"},
}
ROLES = list(PERMISSIONS)


def can(role: str, permission: str) -> bool:
    return permission in PERMISSIONS.get(role, ())


def can_modify_task(user: dict, task: dict, action: str) -> bool:
    """action is 'update' or 'delete'.

    *_any  -> any task.
    *_own  -> update: tasks you created or are assigned to; delete: tasks you created.
    """
    if can(user["role"], f"task:{action}_any"):
        return True
    if not can(user["role"], f"task:{action}_own"):
        return False
    owners = {task["created_by"]}
    if action == "update":
        owners.add(task["assignee_id"])
    return user["id"] in owners
