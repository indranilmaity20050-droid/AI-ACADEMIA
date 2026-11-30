const $ = (s) => document.querySelector(s);
const STATUSES = [["todo", "To do"], ["in_progress", "In progress"], ["done", "Done"]];
const ROLES = ["admin", "manager", "member", "viewer"];
const API_BASE_URL = (
  window.TODOZY_BACKEND_URL ||
  (["localhost", "127.0.0.1"].includes(location.hostname) && location.port !== "8000"
    ? `http://${location.hostname}:8000`
    : location.origin)
).replace(/\/+$/, "");
const RANK = { high: 0, medium: 1, low: 2 };
const EMPTY = { todo: "Nothing waiting. Add a task to get started.", in_progress: "Drag a task here when work starts.", done: "Finished tasks land here." };
const LOGIN_AT_KEY = "loginAt";
const AVATAR_PRESETS = {
  fox: { emoji: "🦊", background: "#ffedd5" },
  cat: { emoji: "🐈", background: "#fce7f3" },
  leaf: { emoji: "🍃", background: "#dcfce7" },
  sun: { emoji: "☀️", background: "#fef3c7" },
  moon: { emoji: "🌙", background: "#e0e7ff" },
  rocket: { emoji: "🚀", background: "#dbeafe" },
  flower: { emoji: "🌸", background: "#fce7f3" },
  wave: { emoji: "🌊", background: "#cffafe" },
};

const state = {
  token: localStorage.getItem("token"), me: null, tasks: new Map(),
  users: [], userStatuses: [], statusFilter: "all", loginRecords: [],
  expandedStatusUsers: new Set(), statusSessions: new Map(),
  statusSessionLoading: new Set(), statusSessionErrors: new Map(),
  todayWork: null, todayWorkDate: "", todayWorkError: "", todayWorkLoading: false, todayWorkFetchedAt: 0,
  attendanceMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  attendanceData: null, attendanceTargetUser: null, attendanceMode: "attendance",
  recordsView: "records", adminAttendanceUsers: [], adminLeaveRequests: [],
  pendingTaskAssignments: [], taskAuditRecords: [],
  expandedBoardColumns: new Set(),
  flash: new Set(), ws: null, retry: 0, query: "", hasRenderedBoard: false,
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const can = (p) => !!state.me && state.me.permissions.includes(p);

// Mirrors backend/rbac.py. The server is the real gatekeeper; this only decides what to show.
function canModify(task, action) {
  if (can(`task:${action}_any`)) return true;
  if (!can(`task:${action}_own`)) return false;
  return task.created_by === state.me.id || (action === "update" && task.assignee_id === state.me.id);
}

async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(`${API_BASE_URL}/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(`Can't reach the ToDozy API at ${API_BASE_URL}. Start the backend server and serve the client folder separately.`);
    }
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(typeof data.detail === "string" ? data.detail : "Check your input and try again");
    error.status = res.status;
    if (res.status === 401 && state.token) {
      await signOut({ serverLogout: false });
    }
    if (res.status === 423 && state.token) {
      await signOut({ serverLogout: false, message: error.message });
    }
    throw error;
  }
  return data;
}

function toast(msg, bad = false) {
  const el = document.createElement("div");
  el.className = "toast" + (bad ? " bad" : "");
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 4000);
}

/* ---------------------------------------------------------- auth */
let mode = "login";
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
  mode = b.dataset.mode;
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  $("#authSubmit").textContent = mode === "login" ? "Sign in" : "Create account";
  $("#authPassword").autocomplete = mode === "login" ? "current-password" : "new-password";
  $("#forgotBtn").hidden = mode !== "login";
  $("#authError").textContent = "";
}));

$("#forgotBtn").onclick = () => {
  const email = $("#authForm").username.value.trim();
  if (email) $("#resetEmail").value = email;
  $("#forgotError").textContent = "";
  $("#authTabs").hidden = true;
  $("#authForm").hidden = true;
  $("#forgotForm").hidden = false;
};

$("#forgotBack").onclick = () => {
  $("#authTabs").hidden = false;
  $("#authForm").hidden = false;
  $("#forgotForm").hidden = true;
};

// Password visibility toggle
document.querySelectorAll(".toggle-password").forEach((toggle) => {
  const pwdInput = document.getElementById(toggle.dataset.target);
  if (pwdInput) {
    toggle.onclick = () => {
      const visible = pwdInput.type === "text";
      pwdInput.type = visible ? "password" : "text";
      toggle.dataset.visible = (!visible).toString();
      toggle.setAttribute("aria-label", visible ? "Show password" : "Hide password");
      toggle.setAttribute("aria-pressed", (!visible).toString());
      const eye = toggle.querySelector(".eye");
      const slash = toggle.querySelector(".eye-slash");
      if (eye && slash) {
        eye.style.display = visible ? "block" : "none";
        slash.style.display = visible ? "none" : "block";
      }
    };
  }
});

$("#forgotForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api("/auth/reset-password", {
      method: "POST",
      body: {
        username: f.get("username"),
        code: f.get("code").trim().toUpperCase(),
        new_password: f.get("new_password"),
      },
    });
    const email = f.get("username");
    e.target.reset();
 
    $("#authTabs").hidden = false;
    $("#authForm").hidden = false;
    $("#forgotForm").hidden = true;
    $("#authForm").username.value = email;
    $("#authError").textContent = "";
    toast("Password updated. Sign in with your new password.");
  } catch (err) { $("#forgotError").textContent = err.message; }
};

$("#authForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const r = await api(`/auth/${mode}`, { method: "POST", body: { username: f.get("username"), password: f.get("password") } });
    state.token = r.token; state.me = r.user;
    state.todayWork = null; state.todayWorkDate = ""; state.todayWorkFetchedAt = 0; state.todayWorkError = "";
    state.attendanceData = null; state.attendanceTargetUser = null;
    localStorage.setItem("token", r.token);
    localStorage.setItem("user", JSON.stringify(r.user));
    localStorage.setItem(LOGIN_AT_KEY, String(Date.parse(r.login_at)));
    $("#auth").hidden = true;
    $("#authLoading").hidden = false;
    $("#authLoadingMessage").textContent = "Loading your dashboard…";
    $("#authRetry").hidden = true;
    e.target.reset();
    await start();
  } catch (err) {
    if (state.token) {
      $("#auth").hidden = true;
      $("#authLoading").hidden = false;
      $("#authLoadingMessage").textContent = `Couldn't load your dashboard: ${err.message}`;
      $("#authRetry").hidden = false;
    } else {
      $("#authLoading").hidden = true;
      $("#auth").hidden = false;
      $("#authError").textContent = err.message;
    }
  }
};

async function signOut(options = {}) {
  const token = state.token;
  if (token && options.serverLogout !== false) {
    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`Server returned ${response.status}`);
    } catch (error) {
      console.error("Could not save sign-out time:", error);
      toast("Couldn't save the sign-out time. Signing out locally.", true);
    }
  }
  state.token = null; state.me = null; state.tasks.clear();
  state.pendingTaskAssignments = [];
  state.todayWork = null; state.todayWorkDate = ""; state.todayWorkFetchedAt = 0; state.todayWorkError = "";
  state.attendanceData = null; state.attendanceTargetUser = null;
  localStorage.removeItem("token");
  localStorage.removeItem("user");
  localStorage.removeItem(LOGIN_AT_KEY);
  delete document.body.dataset.role;
  closeProfile();
  if ($("#taskAssignedDialog").open) $("#taskAssignedDialog").close();
  if ($("#attendanceDialog").open) $("#attendanceDialog").close();
  state.ws?.close();
  if ($("#promotionDialog").open) $("#promotionDialog").close();
  document.body.classList.remove("app-active");
  $("#app").hidden = true; $("#auth").hidden = false;
  $("#authLoading").hidden = true;
  if (options.message) toast(options.message, true);
}
$("#logout").onclick = signOut;
$("#logoutIcon").onclick = signOut;

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function updateSessionDetails() {
  const loginAt = Number(localStorage.getItem(LOGIN_AT_KEY));
  if (Number.isFinite(loginAt) && loginAt > 0) {
    const loginDate = new Date(loginAt);
    $("#loginTime").textContent = [loginDate.getHours(), loginDate.getMinutes(), loginDate.getSeconds()]
      .map((part) => String(part).padStart(2, "0")).join(":");
    $("#sessionDuration").textContent = formatDuration(Math.max(0, Math.floor((Date.now() - loginAt) / 1000)));
  }
  updateTodayWork();
}

function renderAvatarContents(element, user) {
  element.replaceChildren();
  element.style.removeProperty("background-color");
  const type = user.avatar_type;
  const value = user.avatar_value || "";

  if (type === "image" && value.startsWith("data:image/jpeg;base64,")) {
    const image = document.createElement("img");
    image.alt = "";
    image.src = value;
    element.dataset.avatarType = "image";
    element.append(image);
  } else if (type === "emoji" && value) {
    element.dataset.avatarType = "emoji";
    element.textContent = value;
  } else if (type === "preset" && AVATAR_PRESETS[value]) {
    element.dataset.avatarType = "preset";
    element.style.backgroundColor = AVATAR_PRESETS[value].background;
    element.textContent = AVATAR_PRESETS[value].emoji;
  } else {
    element.dataset.avatarType = "initials";
    element.textContent = user.username.split("@")[0].slice(0, 2).toUpperCase();
  }
}

function avatarMarkup(user, className = "admin-avatar") {
  const type = user.avatar_type || "initials";
  const value = user.avatar_value || "";
  let content = esc((user.username || "?").split("@")[0].slice(0, 2).toUpperCase());
  let style = "";
  if (type === "image" && value.startsWith("data:image/jpeg;base64,")) {
    content = `<img src="${esc(value)}" alt="" loading="lazy">`;
  } else if (type === "emoji" && value) {
    content = esc(value);
  } else if (type === "preset" && AVATAR_PRESETS[value]) {
    content = esc(AVATAR_PRESETS[value].emoji);
    style = ` style="background-color:${AVATAR_PRESETS[value].background}"`;
  }
  return `<span class="${className}" data-avatar-type="${esc(type)}"${style}>${content}</span>`;
}

function accountCell(user, suffix = "") {
  const username = user.username || "";
  return `<span class="admin-account-heading">${avatarMarkup(user)}<span>${esc(username)}${suffix}</span></span>`;
}

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function loadTodayWork() {
  if (!state.me) return;
  const current = new Date();
  const dateKey = localDateKey(current);
  if (state.todayWorkLoading || (
    state.todayWorkDate === dateKey && Date.now() - state.todayWorkFetchedAt < 60000
  )) return;
  if (state.todayWorkDate !== dateKey) {
    state.todayWork = null;
    state.todayWorkError = "";
  }
  const start = new Date(current.getFullYear(), current.getMonth(), current.getDate());
  const end = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
  state.todayWorkLoading = true;
  state.todayWorkError = "";
  updateTodayWork();
  try {
    state.todayWork = await api(`/me/work-summary?start_at=${encodeURIComponent(start.toISOString())}&end_at=${encodeURIComponent(end.toISOString())}`);
    state.todayWorkDate = dateKey;
    state.todayWorkFetchedAt = Date.now();
  } catch (error) {
    state.todayWork = null;
    state.todayWorkError = error.message;
  } finally {
    state.todayWorkLoading = false;
    updateTodayWork();
  }
}

function updateTodayWork() {
  const output = $("#todayWorkDuration");
  if (!output) return;
  if (!state.todayWork) {
    output.textContent = state.todayWorkError ? "Unavailable" : "Loading…";
    output.title = state.todayWorkError || "";
    return;
  }
  const asOf = Date.parse(state.todayWork.as_of);
  const now = Date.now();
  const today = new Date(now);
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const endOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
  let seconds = Math.min(86400, Math.max(0, Math.floor(Number(state.todayWork.seconds) || 0)));
  let latestExpiration = asOf;
  for (const expiration of state.todayWork.active_expires_at || []) {
    const expiresAt = Date.parse(expiration);
    if (Number.isFinite(expiresAt)) latestExpiration = Math.max(latestExpiration, expiresAt);
  }
  if (Number.isFinite(asOf) && latestExpiration > asOf) {
    const liveStart = Math.max(asOf, dayStart);
    const liveEnd = Math.min(now, endOfDay, latestExpiration);
    if (liveEnd > liveStart) {
      seconds = Math.min(86400, seconds + Math.floor((liveEnd - liveStart) / 1000));
    }
  }
  output.textContent = formatDuration(seconds);
  output.title = "";
}

function renderProfileAvatar() {
  if (!state.me) return;
  const type = state.me.avatar_type || "initials";
  const value = state.me.avatar_value || "";
  const profileButton = $("#profileBtn");
  profileButton.dataset.role = state.me.role;
  profileButton.title = `${state.me.username} (${state.me.role})`;
  profileButton.setAttribute("aria-label", `Open account profile for ${state.me.username}`);
  renderAvatarContents(profileButton, state.me);
  renderAvatarContents($("#profileAvatarPreview"), state.me);
  const roleLabel = state.me.role.charAt(0).toUpperCase() + state.me.role.slice(1);
  $("#profileRoleBadge").textContent = roleLabel;
  $("#profileRoleBadge").dataset.role = state.me.role;
  $("#avatarRemovePhoto").hidden = type !== "image";
  $("#avatarInitialsButton").setAttribute("aria-pressed", String(type === "initials"));
  $("#profilePopover").querySelectorAll("button[data-avatar-type]").forEach((button) => {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.avatarType === type && button.dataset.avatarValue === value),
    );
  });
}

async function saveAvatar(type, value) {
  try {
    const result = await api("/me/avatar", {
      method: "PATCH",
      body: { avatar_type: type, avatar_value: value },
    });
    state.me = { ...state.me, avatar_type: result.avatar_type, avatar_value: result.avatar_value };
    localStorage.setItem("user", JSON.stringify(state.me));
    renderProfileAvatar();
    toast("Profile picture updated");
  } catch (error) {
    toast(error.message, true);
  }
}

async function cropAvatarImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
  if (file.size > 12 * 1024 * 1024) throw new Error("Choose an image smaller than 12 MB.");

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) throw new Error("This image couldn't be opened.");
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image editing isn't available in this browser.");
    context.drawImage(
      image,
      (image.naturalWidth - side) / 2,
      (image.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
    if (dataUrl.length > 400_000) throw new Error("This image couldn't be compressed enough. Choose another photo.");
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function closeProfile() {
  $("#profilePopover").hidden = true;
  $("#profileBtn").setAttribute("aria-expanded", "false");
}

function positionProfilePopover() {
  const popover = $("#profilePopover");
  if (popover.hidden) return;
  if (window.matchMedia("(max-width: 640px)").matches) {
    const trigger = $("#profileBtn").getBoundingClientRect();
    popover.style.position = "fixed";
    const visibleHeight = window.visualViewport?.height || window.innerHeight;
    const availableTop = visibleHeight - popover.getBoundingClientRect().height - 12;
    popover.style.top = `${Math.max(12, Math.min(trigger.bottom + 8, availableTop))}px`;
    popover.style.right = "12px";
    popover.style.left = "12px";
    popover.style.width = "auto";
  } else {
    ["position", "top", "right", "left", "width"].forEach((property) => popover.style.removeProperty(property));
  }
}

function toggleProfile() {
  const popover = $("#profilePopover");
  const open = popover.hidden;
  popover.hidden = !open;
  $("#profileBtn").setAttribute("aria-expanded", String(open));
  if (open) {
    positionProfilePopover();
    updateSessionDetails();
  }
}

$("#profileBtn").onclick = toggleProfile;
$("#profileClose").onclick = closeProfile;
window.addEventListener("resize", positionProfilePopover);
window.visualViewport?.addEventListener("resize", positionProfilePopover);
$("#avatarUploadButton").onclick = () => $("#avatarUploadInput").click();
$("#avatarCameraButton").onclick = () => $("#avatarCameraInput").click();
$("#avatarUploadInput").onchange = async (event) => {
  const input = event.currentTarget;
  const file = input.files?.[0];
  if (!file) return;
  try {
    await saveAvatar("image", await cropAvatarImage(file));
  } catch (error) {
    toast(error.message, true);
  } finally {
    input.value = "";
  }
};
$("#avatarCameraInput").onchange = $("#avatarUploadInput").onchange;
$("#avatarRemovePhoto").onclick = () => saveAvatar("initials", "");
$("#profilePopover").addEventListener("click", async (event) => {
  const choice = event.target.closest("button[data-avatar-type]");
  if (choice) await saveAvatar(choice.dataset.avatarType, choice.dataset.avatarValue);
  if (event.target.closest("#avatarInitialsButton")) await saveAvatar("initials", "");
});
$("#mobileJumpBtn").onclick = () => {
  const menu = $("#mobileJumpMenu");
  menu.hidden = !menu.hidden;
  $("#mobileJumpBtn").setAttribute("aria-expanded", String(!menu.hidden));
};
$("#mobileJumpMenu").onclick = (event) => {
  const link = event.target.closest("[data-jump-status]");
  if (!link) return;
  event.preventDefault();
  document.querySelector(`#lane-${link.dataset.jumpStatus}`)?.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start",
  });
  $("#mobileJumpMenu").hidden = true;
  $("#mobileJumpBtn").setAttribute("aria-expanded", "false");
};
document.addEventListener("click", (event) => {
  const closeButton = event.target.closest("[data-close-dialog]");
  if (closeButton) closeButton.closest("dialog")?.close();
});
document.querySelector('[data-footer-action="admin-control"]').onclick = async (event) => {
  if (!can("user:manage")) return;
  event.preventDefault();
  if (!$("#statusDialog").open) $("#statusDialog").showModal();
  await loadUserStatuses();
};

document.addEventListener("click", (event) => {
  if (!event.target.closest(".profile-menu")) closeProfile();
  if (!event.target.closest(".mobile-jump")) {
    $("#mobileJumpMenu").hidden = true;
    $("#mobileJumpBtn").setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeProfile();
    $("#mobileJumpMenu").hidden = true;
    $("#mobileJumpBtn").setAttribute("aria-expanded", "false");
  }
});
setInterval(() => {
  if (!$("#profilePopover").hidden) updateSessionDetails();
}, 1000);
setInterval(() => { loadTodayWork(); }, 60000);

async function loadTasks() { state.tasks = new Map((await api("/tasks")).map((t) => [t.id, t])); }
async function loadUsers() { state.users = can("task:assign") ? await api("/users") : []; }

async function start() {
  await Promise.all([loadTasks(), loadUsers(), loadTodayWork()]);
  state.hasRenderedBoard = false;
  document.body.classList.add("app-active");
  $("#auth").hidden = true;
  $("#authLoading").hidden = true;
  $("#app").hidden = false;
  render(); connect();
  maybeShowPendingPromotion();
  await loadPendingTaskAssignments();
}

function maybeShowPendingPromotion() {
  const role = state.me?.pending_promotion_role;
  if (state.me && !state.me.promotion_seen && (role === "member" || role === "manager")) {
    const roleLabel = role.charAt(0).toUpperCase() + role.slice(1);
    $("#promotionMessage").textContent = role === "manager"
      ? "Congratulations on becoming a Manager! Thank you for your contributions. We’re grateful to welcome you into this new leadership role and trust you to help guide the team."
      : `Congratulations on becoming a ${roleLabel}! Thank you for your contributions. We’re grateful to welcome you into this new role and the responsibilities you’ll take on with the team.`;
    if (!$("#promotionDialog").open) $("#promotionDialog").showModal();
  }
}

/* ---------------------------------------------------------- websocket */
function setLive(on) {
  $("#live").classList.toggle("on", on);
  $("#liveText").textContent = on ? "Live" : "Reconnecting";
}

function connect() {
  const wsUrl = new URL("/ws", API_BASE_URL);
  wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
  wsUrl.searchParams.set("token", state.token);
  const ws = new WebSocket(wsUrl.toString());
  state.ws = ws;
  ws.onopen = () => { state.retry = 0; setLive(true); };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = (event) => {
    setLive(false);
    if (!state.token) return;
    if (event.code === 4401 || event.code === 4403) {
      signOut({
        serverLogout: false,
        message: event.reason || "This session is no longer valid. Please sign in again.",
      });
      return;
    }
    setTimeout(async () => {
      if (!state.token) return;
      try { await loadTasks(); render(); } catch {}   // catch up on anything missed while offline
      if (state.token) connect();
    }, Math.min(1000 * 2 ** state.retry++, 10000));
  };
}
setInterval(() => state.ws?.readyState === 1 && state.ws.send('{"type":"ping"}'), 25000);

async function handle(msg) {
  const mine = (by) => by === state.me.username;
  switch (msg.type) {
    case "task_created":
    case "task_updated": {
      state.tasks.set(msg.task.id, msg.task);
      if (!mine(msg.by)) {
        state.flash.add(msg.task.id);
        toast(`${msg.by} ${msg.type === "task_created" ? "added" : "updated"} “${msg.task.title}”`);
      }
      render(); state.flash.clear();
      if (can("user:manage") && $("#tasksRecordDialog").open) await loadTaskAuditRecords();
      break;
    }
    case "task_deleted":
      state.tasks.delete(msg.id); render();
      if (!mine(msg.by)) toast(`${msg.by} deleted “${msg.title}”`);
      if (can("user:manage") && $("#tasksRecordDialog").open) await loadTaskAuditRecords();
      break;
    case "task_assigned":
      if (msg.notification) enqueueTaskAssignment(msg.notification);
      break;
    case "users_changed":
      await loadUsers().catch(() => {});
      renderTeam();
      if ($("#statusDialog").open) await refreshUserStatus();
      break;
    case "role_changed":
      state.me = await api("/me");
      localStorage.setItem("user", JSON.stringify(state.me));
      await loadUsers().catch(() => {});
      render(); toast(`Your role is now ${msg.role}`);
      break;
    case "role_promoted":
      state.me = await api("/me");
      localStorage.setItem("user", JSON.stringify(state.me));
      await loadUsers().catch(() => {});
      render();
      maybeShowPendingPromotion();
      break;
    case "avatar_changed":
      if (state.me && Number(msg.user_id) === Number(state.me.id)) {
        state.me = await api("/me");
        localStorage.setItem("user", JSON.stringify(state.me));
        renderProfileAvatar();
      }
      break;
    case "leave_request_received":
      if (can("user:manage")) {
        state.adminLeaveRequests = [
          { ...msg, status: "pending" },
          ...state.adminLeaveRequests.filter((request) => Number(request.id) !== Number(msg.id)),
        ];
        renderAdminLeaveRequests();
        if ($("#recordsDialog").open && state.recordsView === "attendance") await loadAdminAttendance();
        toast(`${msg.username} requested leave for ${msg.leave_date}`);
      }
      break;
    case "leave_request_reviewed":
      if (can("user:manage") && $("#recordsDialog").open && state.recordsView === "attendance") {
        await loadAdminAttendance();
      }
      if ($("#attendanceDialog").open && Number(state.attendanceTargetUser?.id) === Number(msg.leave_request?.user_id)) {
        await loadAttendanceMonth();
      }
      break;
    case "leave_request_updated":
      if ($("#attendanceDialog").open && Number(state.attendanceTargetUser?.id) === Number(msg.leave_request?.user_id)) {
        await loadAttendanceMonth();
      }
      break;
    case "access_revoked":
      await signOut({ serverLogout: false, message: msg.message });
      break;
  }
}

/* ---------------------------------------------------------- rendering */
function formatTaskTimestamp(value, includeSeconds = true) {
  if (!value) return "Time not recorded";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Time not recorded";
  return date.toLocaleString(undefined, {
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", ...(includeSeconds ? { second: "2-digit" } : {}),
  });
}

function formatElapsedTime(value, now = Date.now()) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "Time unavailable";
  const minutesElapsed = Math.max(0, Math.floor((now - timestamp) / 60000));
  const days = Math.floor(minutesElapsed / 1440);
  const hours = Math.floor((minutesElapsed % 1440) / 60);
  const minutes = minutesElapsed % 60;
  if (days) return `${days}d ${hours}h ${minutes}m ago`;
  if (hours) return `${hours} hours ${minutes} mins ago`;
  return `${minutes} mins ago`;
}

function taskArrivalTime(task) {
  return task.assigned_at || task.created_at;
}

function card(t) {
  const edit = canModify(t, "update"), del = canModify(t, "delete");
  const arrivalTime = taskArrivalTime(t);
  const arrivalLabel = t.assigned_at ? "Assigned" : "Created";
  const creator = t.creator_name || "—";
  const assigner = t.assigned_by_name || creator;
  const attributionLabel = t.assigned_by_name ? "Assigned by" : "Created by";
  const assignee = t.assignee_name || "Unassigned";
  const arrivalTitle = `${arrivalLabel} ${formatTaskTimestamp(arrivalTime)}`;
  return `<article class="card ${state.flash.has(t.id) ? "flash" : ""}" data-id="${t.id}" data-pri="${t.priority}" draggable="${edit}" tabindex="0" aria-label="Task: ${esc(t.title)}. Press Enter to view details." aria-haspopup="dialog">
    <div class="card-heading">
      <h3>${esc(t.title)}</h3>
      <span class="pri" data-pri="${esc(t.priority)}">${esc(t.priority)}</span>
    </div>
    <div class="card-people">
      <span title="${esc(attributionLabel)}: ${esc(assigner)}"><b>${t.assigned_by_name ? "Assigned by" : "Created by"}</b><span>${esc(assigner)}</span></span>
      <span title="Assigned to: ${esc(assignee)}"><b>To</b><span>${esc(assignee)}</span></span>
    </div>
    <div class="card-timing" title="${esc(arrivalTitle)}">
      <time datetime="${esc(arrivalTime || "")}">${esc(arrivalLabel)}: ${esc(formatTaskTimestamp(arrivalTime, false))}</time>
      <span data-elapsed-at="${esc(arrivalTime || "")}">${esc(formatElapsedTime(arrivalTime))}</span>
    </div>
    <footer>
      <span class="acts">${edit ? '<button type="button" data-act="edit">Edit</button>' : ""}${del ? '<button type="button" data-act="delete">Delete</button>' : ""}</span>
    </footer>
  </article>`;
}

function updateTaskElapsedLabels() {
  const now = Date.now();
  document.querySelectorAll("[data-elapsed-at]").forEach((element) => {
    element.textContent = formatElapsedTime(element.dataset.elapsedAt, now);
  });
}

setInterval(updateTaskElapsedLabels, 60000);

function render() {
  if (!state.me) return;
  document.body.dataset.role = state.me.role;
  renderProfileAvatar();
  const roleTitle = state.me.role.charAt(0).toUpperCase() + state.me.role.slice(1);
  $("#dashboardTitle").textContent = `${roleTitle} Dashboard`;
  $("#profileEmail").textContent = state.me.username;
  $("#newTask").hidden = !can("task:create");
  const canManageUsers = can("user:manage");
  $("#tasksRecordBtn").hidden = !canManageUsers;
  $("#attendanceBtn").hidden = canManageUsers || !["manager", "member", "viewer"].includes(state.me.role);
  $("#statusBtn").hidden = !canManageUsers;
  $("#teamBtn").hidden = !canManageUsers;
  $("#recordsBtn").hidden = !canManageUsers;
  $("#requisitionBtn").hidden = !canManageUsers;
  if (!canManageUsers) {
    state.userStatuses = [];
    if ($("#statusDialog").open) $("#statusDialog").close();
  }
  const q = state.query.toLowerCase();
  const all = [...state.tasks.values()].filter((t) =>
    !q || `${t.title} ${t.description} ${t.assignee_name || ""}`.toLowerCase().includes(q));
  $("#board").innerHTML = STATUSES.map(([key, label]) => {
    const items = all.filter((t) => t.status === key)
      .sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || "") || RANK[a.priority] - RANK[b.priority]);
    const expanded = state.expandedBoardColumns.has(key);
    const visibleItems = expanded ? items : items.slice(0, 10);
    return `<section class="board-column" id="lane-${key}" data-status="${key}" aria-labelledby="lane-title-${key}">
      <header class="lane-heading">
        <h2 id="lane-title-${key}">${label}</h2>
        <span class="count">${items.length}</span>
      </header>
      <div class="lane${state.hasRenderedBoard ? "" : " lane-enter"}" data-status="${key}" aria-label="${label} tasks">
        <div class="stack">${visibleItems.map(card).join("") || `<p class="empty">${EMPTY[key]}</p>`}</div>
      </div>${items.length > 10
        ? `<button type="button" class="show-more" data-show-more="${key}" aria-expanded="${expanded}">${expanded ? "Show Less" : "Show More..."}</button>`
        : ""}
    </section>`;
  }).join("");
  state.hasRenderedBoard = true;
}

$("#search").oninput = (e) => { state.query = e.target.value; render(); };

/* ---------------------------------------------------------- board interactions */
const board = $("#board");
board.addEventListener("click", (e) => {
  const toggle = e.target.closest("[data-show-more]");
  if (!toggle) return;
  const status = toggle.dataset.showMore;
  if (state.expandedBoardColumns.has(status)) state.expandedBoardColumns.delete(status);
  else state.expandedBoardColumns.add(status);
  render();
});
board.addEventListener("animationend", (e) => {
  if (e.target.matches(".lane-enter")) e.target.classList.remove("lane-enter");
});

board.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cardElement = e.target.closest(".card");
  if (!cardElement || cardElement.classList.contains("drag")) return;
  const rect = cardElement.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width - 0.5;
  const y = (e.clientY - rect.top) / rect.height - 0.5;
  cardElement.style.setProperty("--card-tilt-x", `${(x * 4).toFixed(2)}deg`);
  cardElement.style.setProperty("--card-tilt-y", `${(-y * 4).toFixed(2)}deg`);
});

board.addEventListener("pointerout", (e) => {
  const cardElement = e.target.closest(".card");
  if (!cardElement || (e.relatedTarget && cardElement.contains(e.relatedTarget))) return;
  cardElement.style.removeProperty("--card-tilt-x");
  cardElement.style.removeProperty("--card-tilt-y");
});

board.addEventListener("click", async (e) => {
  const cardElement = e.target.closest(".card");
  if (!cardElement) return;
  const task = state.tasks.get(+cardElement.dataset.id);
  if (!task) return;
  const btn = e.target.closest("[data-act]");
  if (btn) {
    if (btn.dataset.act === "edit") return openTask(task);
    if (btn.dataset.act === "delete") return deleteTask(task);
  }
  if (e.target.closest("button, a, input, select, textarea")) return;
  openTaskDetails(task);
});

board.addEventListener("keydown", (e) => {
  if ((e.key !== "Enter" && e.key !== " ") || e.target.closest("button, a, input, select, textarea")) return;
  const cardElement = e.target.closest(".card");
  if (!cardElement || e.target !== cardElement) return;
  e.preventDefault();
  openTaskDetails(state.tasks.get(+cardElement.dataset.id));
});

board.addEventListener("dragstart", (e) => {
  const c = e.target.closest(".card"); if (!c) return;
  e.dataTransfer.setData("text/plain", c.dataset.id); c.classList.add("drag");
});
board.addEventListener("dragend", () => document.querySelectorAll(".drag,.over").forEach((el) => el.classList.remove("drag", "over")));
board.addEventListener("dragover", (e) => { const l = e.target.closest(".lane"); if (l) { e.preventDefault(); l.classList.add("over"); } });
board.addEventListener("dragleave", (e) => { const l = e.target.closest(".lane"); if (l && !l.contains(e.relatedTarget)) l.classList.remove("over"); });
board.addEventListener("drop", async (e) => {
  e.preventDefault();
  const lane = e.target.closest(".lane"); lane?.classList.remove("over");
  const task = state.tasks.get(+e.dataTransfer.getData("text/plain"));
  if (!lane || !task || task.status === lane.dataset.status) return;
  try {
    const t = await api(`/tasks/${task.id}`, { method: "PATCH", body: { status: lane.dataset.status } });
    state.tasks.set(t.id, t); render();
  } catch (err) { toast(err.message, true); }
});

/* ---------------------------------------------------------- task dialog */
function openTaskDetails(task) {
  if (!task) return;
  const statusLabel = STATUSES.find(([status]) => status === task.status)?.[1] || task.status;
  const arrivalTime = taskArrivalTime(task);
  const arrivalLabel = task.assigned_at ? "Time since assignment" : "Time since creation";
  const dialog = $("#taskDetailsDialog");
  dialog.dataset.taskId = task.id;
  $("#taskDetailsTitle").textContent = task.title;
  $("#taskDetailsBody").innerHTML = `
    <div class="task-detail-badges">
      <span class="task-status-badge" data-status="${esc(task.status)}">${esc(statusLabel)}</span>
      <span class="pri" data-pri="${esc(task.priority)}">${esc(task.priority)}</span>
    </div>
    <p class="task-detail-description">${task.description ? esc(task.description) : "No description provided."}</p>
    <dl class="task-detail-meta">
      <div><dt>Created by</dt><dd>${esc(task.creator_name || "—")}</dd></div>
      <div><dt>Assigned by</dt><dd>${task.assignee_id
        ? esc(task.assigned_by_name || "Not recorded for this task")
        : "—"}</dd></div>
      <div><dt>Assigned to</dt><dd>${esc(task.assignee_name || "Unassigned")}</dd></div>
      <div><dt>Created at</dt><dd>${esc(formatTaskTimestamp(task.created_at))}</dd></div>
      <div><dt>Assigned at</dt><dd>${task.assignee_id
        ? esc(task.assigned_at ? formatTaskTimestamp(task.assigned_at) : "Not recorded for this task")
        : "—"}</dd></div>
      <div><dt>${arrivalLabel}</dt><dd><span data-elapsed-at="${esc(arrivalTime || "")}">${esc(formatElapsedTime(arrivalTime))}</span></dd></div>
      <div><dt>Last updated</dt><dd>${esc(formatRecordTime(task.updated_at))}</dd></div>
    </dl>`;
  $("#taskDetailsActions").innerHTML = `
    ${canModify(task, "update") ? '<button type="button" data-detail-act="edit">Edit task</button>' : ""}
    ${canModify(task, "delete") ? '<button type="button" class="task-delete-action" data-detail-act="delete">Delete task</button>' : ""}`;
  dialog.showModal();
}

async function deleteTask(task) {
  if (!confirm(`Delete “${task.title}”?`)) return;
  try {
    await api(`/tasks/${task.id}`, { method: "DELETE" });
    state.tasks.delete(task.id);
    if ($("#taskDetailsDialog").open) $("#taskDetailsDialog").close();
    render();
  } catch (err) { toast(err.message, true); }
}

$("#taskDetailsClose").onclick = () => $("#taskDetailsDialog").close();
$("#taskDetailsActions").onclick = async (e) => {
  const button = e.target.closest("[data-detail-act]");
  if (!button) return;
  const task = state.tasks.get(+$("#taskDetailsDialog").dataset.taskId);
  if (!task) return;
  if (button.dataset.detailAct === "edit") {
    $("#taskDetailsDialog").close();
    openTask(task);
  } else if (button.dataset.detailAct === "delete") {
    await deleteTask(task);
  }
};

function enqueueTaskAssignment(notification) {
  const notificationId = Number(notification.id);
  if (!Number.isFinite(notificationId) ||
      state.pendingTaskAssignments.some((item) => Number(item.id) === notificationId)) return;
  state.pendingTaskAssignments.push(notification);
  state.pendingTaskAssignments.sort((a, b) =>
    String(a.assigned_at || "").localeCompare(String(b.assigned_at || "")) || Number(a.id) - Number(b.id));
  showNextTaskAssignment();
}

function showNextTaskAssignment() {
  const notification = state.pendingTaskAssignments[0];
  if (!notification || $("#taskAssignedDialog").open) return;
  if ($("#promotionDialog").open || $("#taskDialog").open || $("#taskDetailsDialog").open) return;
  $("#taskAssignedDialog").dataset.notificationId = notification.id;
  const statusLabel = STATUSES.find(([status]) => status === notification.status)?.[1] || notification.status;
  $("#assignedTaskTitle").textContent = notification.task_title;
  $("#assignedTaskBadges").innerHTML = `
    <span class="task-status-badge" data-status="${esc(notification.status)}">${esc(statusLabel)}</span>
    <span class="pri" data-pri="${esc(notification.priority)}">${esc(notification.priority)}</span>`;
  $("#assignedTaskDescription").textContent =
    notification.task_description || "No description provided.";
  $("#assignedTaskBy").textContent = notification.assigned_by_email || "—";
  $("#assignedTaskAt").textContent = formatTaskTimestamp(notification.assigned_at);
  $("#taskAssignedError").textContent = "";
  $("#taskAssignedDialog").showModal();
}

async function loadPendingTaskAssignments() {
  try {
    const notifications = await api("/me/task-assignment-notifications");
    notifications.forEach(enqueueTaskAssignment);
  } catch (error) {
    toast(`Couldn't load task assignment notifications: ${error.message}`, true);
  }
}

$("#taskAssignedDialog").addEventListener("cancel", (event) => event.preventDefault());
$("#taskAssignedDialog").addEventListener("close", showNextTaskAssignment);
$("#taskAssignedAck").onclick = async () => {
  const notificationId = Number($("#taskAssignedDialog").dataset.notificationId);
  const notification = state.pendingTaskAssignments.find((item) => Number(item.id) === notificationId);
  if (!notification) return;
  const button = $("#taskAssignedAck");
  button.disabled = true;
  $("#taskAssignedError").textContent = "";
  try {
    await api("/me/ack-task-assignment", {
      method: "POST",
      body: { notification_id: notification.id },
    });
    state.pendingTaskAssignments = state.pendingTaskAssignments.filter(
      (item) => Number(item.id) !== Number(notification.id),
    );
    $("#taskAssignedDialog").close();
  } catch (error) {
    $("#taskAssignedError").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

["#promotionDialog", "#taskDialog", "#taskDetailsDialog"].forEach((selector) => {
  $(selector).addEventListener("close", showNextTaskAssignment);
});

function openTask(task) {
  $("#taskForm").dataset.id = task?.id ?? "";
  $("#taskDialogTitle").textContent = task ? "Edit task" : "New task";
  $("#fTitle").value = task?.title ?? "";
  $("#fDesc").value = task?.description ?? "";
  $("#fStatus").value = task?.status ?? "todo";
  $("#fPri").value = task?.priority ?? "medium";
  $("#assigneeField").hidden = !can("task:assign");
  $("#fAssignee").innerHTML = `<option value="">Unassigned</option>` +
    state.users.map((u) => `<option value="${u.id}">${esc(u.username)} (${u.role})</option>`).join("");
  $("#fAssignee").value = task?.assignee_id ?? "";
  $("#taskError").textContent = "";
  $("#taskDialog").showModal();
}
$("#newTask").onclick = () => openTask(null);
$("#taskCancel").onclick = () => $("#taskDialog").close();

$("#taskForm").onsubmit = async (e) => {
  e.preventDefault();
  const id = e.target.dataset.id;
  const body = { title: $("#fTitle").value.trim(), description: $("#fDesc").value.trim(), status: $("#fStatus").value, priority: $("#fPri").value };
  if (can("task:assign")) body.assignee_id = $("#fAssignee").value ? +$("#fAssignee").value : null;
  try {
    const t = await api(id ? `/tasks/${id}` : "/tasks", { method: id ? "PATCH" : "POST", body });
    state.tasks.set(t.id, t); render(); $("#taskDialog").close();
  } catch (err) { $("#taskError").textContent = err.message; }
};

/* ---------------------------------------------------------- team dialog (admin) */
function renderTeam() {
  if (!$("#teamDialog").open) return;
  $("#teamRows").innerHTML = state.users.map((u) => `<tr>
    <td data-label="Person" title="${esc(u.username)}">${accountCell(u, u.id === state.me.id ? " (you)" : "")}</td>
    <td data-label="Role"><select data-uid="${u.id}" ${u.id === state.me.id ? "disabled" : ""}>
      ${ROLES.map((r) => `<option ${r === u.role ? "selected" : ""}>${r}</option>`).join("")}</select></td>
    <td data-label="Access">${u.id === state.me.id ? "—" : `<button type="button" data-reset-uid="${u.id}">Reset code</button>`}</td></tr>`).join("");
}
$("#teamBtn").onclick = async () => { await loadUsers(); $("#teamDialog").showModal(); renderTeam(); };
$("#teamClose").onclick = () => $("#teamDialog").close();

$("#requisitionBtn").onclick = () => {
  $("#requisitionError").textContent = "";
  $("#requisitionDialog").showModal();
};
$("#requisitionCancel").onclick = () => {
  $("#requisitionForm").reset();
  $("#requisitionDialog").close();
};
$("#requisitionForm").onsubmit = async (event) => {
  event.preventDefault();
  $("#requisitionError").textContent = "";
  const form = new FormData(event.currentTarget);
  try {
    const result = await api("/admin/requisitions", {
      method: "POST",
      body: {
        username: form.get("username"),
        password: form.get("password"),
        role: form.get("role"),
        department: form.get("department").trim(),
      },
    });
    $("#requisitionForm").reset();
    $("#requisitionDialog").close();
    await loadUsers();
    renderTeam();
    toast(`Created ${result.assigned_role} account for ${result.username}`);
  } catch (error) {
    $("#requisitionError").textContent = error.message;
  }
};

$("#promotionDialog").addEventListener("cancel", (event) => event.preventDefault());
$("#promotionContinue").onclick = async () => {
  const button = $("#promotionContinue");
  button.disabled = true;
  $("#promotionError").textContent = "";
  try {
    await api("/me/ack-promotion", { method: "POST" });
    state.me.promotion_seen = true;
    localStorage.setItem("user", JSON.stringify(state.me));
    $("#promotionDialog").close();
  } catch (error) {
    $("#promotionError").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

function formatRecordTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

async function loadTaskAuditRecords() {
  if (!can("user:manage")) return;
  $("#tasksRecordError").textContent = "";
  $("#tasksRecordRows").innerHTML = '<tr><td colspan="7">Loading task activity…</td></tr>';
  try {
    state.taskAuditRecords = await api("/admin/tasks-records");
    const activityLabels = {
      created: "Created",
      assigned: "Assigned",
      unassigned: "Unassigned",
      status_changed: "Status changed",
      deleted: "Deleted",
    };
    $("#tasksRecordRows").innerHTML = state.taskAuditRecords.length
      ? state.taskAuditRecords.map((record) => {
        const statusLabel = STATUSES.find(([status]) => status === record.status)?.[1] || record.status;
        return `<tr>
          <td data-label="Task title">${esc(record.task_title)}</td>
          <td data-label="Activity">${esc(activityLabels[record.activity] || record.activity)}</td>
          <td data-label="Priority"><span class="pri" data-pri="${esc(record.priority)}">${esc(record.priority)}</span></td>
          <td data-label="Assigned to">${esc(record.assignee_email)}</td>
          <td data-label="Assigned / Created by">${esc(record.actor_email)}</td>
          <td data-label="Assigned / Created time">${esc(formatRecordTime(record.event_at))}</td>
          <td data-label="Current status">${esc(statusLabel)}</td>
        </tr>`;
      }).join("")
      : '<tr><td colspan="7">No task activity recorded yet.</td></tr>';
  } catch (error) {
    $("#tasksRecordRows").innerHTML = '<tr><td colspan="7">Task activity could not be loaded.</td></tr>';
    $("#tasksRecordError").textContent = error.message;
  }
}

$("#tasksRecordBtn").onclick = async () => {
  if (!can("user:manage")) return;
  $("#tasksRecordDialog").showModal();
  await loadTaskAuditRecords();
};
$("#tasksRecordRefresh").onclick = loadTaskAuditRecords;
$("#tasksRecordClose").onclick = () => $("#tasksRecordDialog").close();

function recordLocalDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function renderLoginRecords() {
  const accountFilter = $("#recordsUserFilter").value.trim().toLowerCase();
  const dateFilter = $("#recordsDateFilter").value;
  const records = state.loginRecords.filter((record) =>
    (!accountFilter || record.username.toLowerCase().includes(accountFilter))
    && (!dateFilter || recordLocalDate(record.login_at) === dateFilter));
  $("#recordsRows").innerHTML = records.map((record) => `<tr>
    <td>${accountCell(record)}</td>
    <td>${esc(record.role)}</td>
    <td>${record.entry_number}</td>
    <td>${esc(formatRecordTime(record.login_at))}</td>
    <td>${record.logout_at
      ? esc(formatRecordTime(record.logout_at))
      : record.ended_at ? `${esc(formatRecordTime(record.ended_at))} (expired)` : "Still signed in"}</td>
    <td>${record.duration_seconds == null ? "—" : formatDuration(record.duration_seconds)}</td>
  </tr>`).join("") || `<tr><td colspan="6">No matching session entries found.</td></tr>`;
}

async function loadLoginRecords() {
  $("#recordsError").textContent = "";
  $("#recordsRows").innerHTML = `<tr><td colspan="6">Loading records…</td></tr>`;
  if (!can("user:manage")) {
    state.loginRecords = [];
    $("#recordsRows").innerHTML = "";
    $("#recordsError").textContent = "You don't have permission to view login records. Ask an administrator for access.";
    return;
  }
  try {
    state.loginRecords = await api("/admin/login-records");
    renderLoginRecords();
  } catch (error) {
    state.loginRecords = [];
    $("#recordsRows").innerHTML = "";
    if (error.status === 403) {
      $("#recordsError").textContent = "You don't have permission to view login records. Ask an administrator for access.";
    } else if (error.status === 404) {
      $("#recordsError").textContent = "Login history is unavailable right now. Please try again later.";
    } else {
      $("#recordsError").textContent = error.message;
    }
  }
}

$("#recordsBtn").onclick = async () => {
  state.recordsView = "records";
  setRecordsView();
  $("#recordsDialog").showModal();
  await loadLoginRecords();
};
$("#recordsRefresh").onclick = () => state.recordsView === "attendance"
  ? loadAdminAttendance()
  : loadLoginRecords();
$("#recordsClose").onclick = () => $("#recordsDialog").close();
$("#recordsUserFilter").oninput = renderLoginRecords;
$("#recordsDateFilter").oninput = renderLoginRecords;

function setRecordsView() {
  $("#recordsPanel").hidden = state.recordsView !== "records";
  $("#adminAttendancePanel").hidden = state.recordsView !== "attendance";
  document.querySelectorAll("[data-records-view]").forEach((button) => {
    button.setAttribute("aria-selected", String(button.dataset.recordsView === state.recordsView));
  });
  if (state.recordsView === "attendance" && $("#recordsDialog").open) loadAdminAttendance();
}

document.querySelectorAll("[data-records-view]").forEach((button) => {
  button.onclick = () => {
    state.recordsView = button.dataset.recordsView;
    setRecordsView();
  };
});

function attendanceMonthWindow() {
  const start = new Date(state.attendanceMonth.getFullYear(), state.attendanceMonth.getMonth(), 1);
  const end = new Date(state.attendanceMonth.getFullYear(), state.attendanceMonth.getMonth() + 1, 1);
  const query = new URLSearchParams({
    year: String(state.attendanceMonth.getFullYear()),
    month: String(state.attendanceMonth.getMonth() + 1),
    start_at: start.toISOString(),
    end_at: end.toISOString(),
  });
  if (state.attendanceTargetUser?.adminView) query.set("user_id", String(state.attendanceTargetUser.id));
  return query.toString();
}

function clockTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function attendanceDaySummary(day) {
  const start = day.getTime();
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  const now = Date.now();
  let seconds = 0;
  let firstLogin = null;
  let lastLogout = null;
  let active = false;
  let entries = 0;
  for (const session of state.attendanceData?.sessions || []) {
    const login = Date.parse(session.login_at);
    const expiry = Date.parse(session.expires_at);
    const logout = session.logout_at ? Date.parse(session.logout_at) : NaN;
    if (!Number.isFinite(login) || !Number.isFinite(expiry)) continue;
    const sessionEnd = Number.isFinite(logout) ? logout : Math.min(expiry, now);
    const overlapStart = Math.max(start, login);
    const overlapEnd = Math.min(end, sessionEnd);
    if (overlapEnd > overlapStart) {
      seconds += Math.floor((overlapEnd - overlapStart) / 1000);
      firstLogin = firstLogin === null ? overlapStart : Math.min(firstLogin, overlapStart);
      entries += login >= start && login < end ? 1 : 0;
    }
    if (!Number.isFinite(logout) && login <= now && now < expiry && now >= start && now < end) {
      active = true;
    } else if (sessionEnd >= start && sessionEnd < end && sessionEnd <= now) {
      lastLogout = lastLogout === null ? sessionEnd : Math.max(lastLogout, sessionEnd);
    }
  }
  return {
    seconds,
    entries,
    firstLogin: firstLogin === null ? "—" : clockTime(firstLogin),
    lastLogout: active ? "In progress" : lastLogout === null ? "—" : clockTime(lastLogout),
    active,
  };
}

function leaveRequestsForDate(dateKey) {
  return (state.attendanceData?.leave_requests || []).filter((request) => request.leave_date === dateKey);
}

function renderAttendanceCalendar() {
  const month = state.attendanceMonth;
  const y = month.getFullYear();
  const m = month.getMonth();
  $("#attendanceMonthLabel").textContent = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const today = new Date();
  $("#attendanceToday").textContent = `Today · ${today.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  const target = state.attendanceTargetUser || state.me;
  $("#attendanceUserLabel").innerHTML = target ? accountCell(target) : "";
  document.querySelectorAll("[data-attendance-mode]").forEach((button) => {
    button.setAttribute("aria-selected", String(button.dataset.attendanceMode === state.attendanceMode));
  });
  $("#attendanceLeavePanel").hidden = state.attendanceMode !== "leave";
  $("#leaveRequestForm").hidden = !!state.attendanceTargetUser?.adminView;
  $("#attendanceLeaveHistory").innerHTML = renderAttendanceLeaveHistory();

  const offset = new Date(y, m, 1).getDay();
  const dayCount = new Date(y, m + 1, 0).getDate();
  const todayKey = localDateKey(today);
  const selectedKey = state.attendanceSelectedDate || todayKey;
  const cells = Array.from({ length: offset }, () => '<span class="attendance-day-empty" aria-hidden="true"></span>');
  for (let date = 1; date <= dayCount; date += 1) {
    const day = new Date(y, m, date);
    const dateKey = localDateKey(day);
    const summary = attendanceDaySummary(day);
    const requests = leaveRequestsForDate(dateKey);
    const approved = requests.some((request) => request.status === "approved");
    const pending = requests.some((request) => request.status === "pending");
    const rejected = requests.some((request) => request.status === "rejected");
    let status = "future";
    if (summary.seconds > 0 || approved) status = "present";
    else if (pending) status = "pending";
    else if (rejected || dateKey < todayKey) status = "absent";
    else if (day.getDay() === 6) status = "off";
    const hours = Math.floor(summary.seconds / 3600);
    const minutes = Math.floor((summary.seconds % 3600) / 60);
    const durationLabel = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")} Hrs`;
    const label = `${dateKey}: ${status}; first login ${summary.firstLogin}; last logout ${summary.lastLogout}; ${hours} hours ${minutes} minutes; ${summary.entries} entries`;
    cells.push(`<button type="button" class="attendance-day" data-date="${dateKey}" data-status="${status}" role="gridcell" aria-label="${esc(label)}" aria-pressed="${dateKey === selectedKey}">
      <span class="attendance-day-number">${date}</span><span class="attendance-status-dot" aria-hidden="true"></span>
      <span class="attendance-day-time"><b>In</b> ${summary.firstLogin}</span>
      <span class="attendance-day-time"><b>Out</b> ${summary.lastLogout}</span>
      <span class="attendance-day-total">${durationLabel}</span>
      <span class="attendance-day-entries">${summary.entries} ${summary.entries === 1 ? "entry" : "entries"}</span>
    </button>`);
  }
  $("#attendanceCalendar").innerHTML = cells.join("");
  if ($("#leaveDate").value === "") $("#leaveDate").value = selectedKey;
}

function renderAttendanceLeaveHistory() {
  const requests = [...(state.attendanceData?.leave_requests || [])]
    .sort((a, b) => b.leave_date.localeCompare(a.leave_date) || b.created_at.localeCompare(a.created_at));
  if (!requests.length) return '<p class="attendance-empty">No leave requests for this month.</p>';
  return `<h3>${state.attendanceTargetUser?.adminView ? "Leave requests" : "Your leave requests"}</h3>
    <div class="attendance-leave-history">${requests.map((request) => `
      <article class="attendance-leave-item" data-status="${esc(request.status)}">
        <div><strong>${esc(request.leave_date)}</strong><span class="leave-status">${esc(request.status)}</span></div>
        <p>${esc(request.reason)}</p>
        ${state.attendanceTargetUser?.adminView && request.status === "pending" ? `<div class="leave-review-actions">
          <button type="button" data-review-leave="${request.id}" data-review-status="approved">Approve</button>
          <button type="button" data-review-leave="${request.id}" data-review-status="rejected">Reject</button>
        </div>` : ""}
      </article>`).join("")}</div>`;
}

async function loadAttendanceMonth() {
  if (!state.attendanceTargetUser && !state.me) return;
  $("#attendanceError").textContent = "";
  state.attendanceData = null;
  $("#attendanceCalendar").innerHTML = '<p class="attendance-empty">Loading attendance…</p>';
  $("#attendanceLeaveHistory").innerHTML = renderAttendanceLeaveHistory();
  try {
    state.attendanceData = await api(`/attendance/monthly?${attendanceMonthWindow()}`);
    renderAttendanceCalendar();
  } catch (error) {
    state.attendanceData = null;
    $("#attendanceCalendar").innerHTML = "";
    $("#attendanceLeaveHistory").innerHTML = renderAttendanceLeaveHistory();
    $("#attendanceError").textContent = error.message;
  }
}

async function openAttendance(user = state.me, adminView = false) {
  state.attendanceTargetUser = adminView ? { ...user, adminView: true } : null;
  state.attendanceMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  state.attendanceSelectedDate = localDateKey(new Date());
  state.attendanceMode = "attendance";
  $("#attendanceDialog").showModal();
  renderAttendanceCalendar();
  await loadAttendanceMonth();
}

$("#attendanceBtn").onclick = () => openAttendance();
$("#attendancePrevious").onclick = async () => {
  state.attendanceMonth = new Date(state.attendanceMonth.getFullYear(), state.attendanceMonth.getMonth() - 1, 1);
  await loadAttendanceMonth();
};
$("#attendanceNext").onclick = async () => {
  state.attendanceMonth = new Date(state.attendanceMonth.getFullYear(), state.attendanceMonth.getMonth() + 1, 1);
  await loadAttendanceMonth();
};
$("#attendanceRefresh").onclick = loadAttendanceMonth;
$("#attendanceCloseIcon").onclick = () => $("#attendanceDialog").close();
$("#attendanceDone").onclick = () => $("#attendanceDialog").close();
document.querySelectorAll("[data-attendance-mode]").forEach((button) => {
  button.onclick = () => {
    state.attendanceMode = button.dataset.attendanceMode;
    renderAttendanceCalendar();
  };
});
$("#attendanceCalendar").onclick = (event) => {
  const day = event.target.closest("[data-date]");
  if (!day) return;
  state.attendanceSelectedDate = day.dataset.date;
  $("#leaveDate").value = day.dataset.date;
  renderAttendanceCalendar();
};

$("#leaveRequestForm").onsubmit = async (event) => {
  event.preventDefault();
  $("#leaveRequestError").textContent = "";
  try {
    await api("/attendance/leave-requests", {
      method: "POST",
      body: { leave_date: $("#leaveDate").value, reason: $("#leaveReason").value.trim() },
    });
    $("#leaveReason").value = "";
    toast("Leave request sent to the admin");
    await loadAttendanceMonth();
  } catch (error) {
    $("#leaveRequestError").textContent = error.message;
  }
};

async function loadAdminAttendance() {
  if (!can("user:manage")) return;
  $("#adminAttendanceError").textContent = "";
  $("#adminAttendanceRows").innerHTML = '<tr><td colspan="4">Loading team attendance…</td></tr>';
  try {
    const [users, requests] = await Promise.all([
      api("/admin/attendance/users"),
      api("/admin/attendance/leave-requests?status=pending"),
    ]);
    state.adminAttendanceUsers = users;
    state.adminLeaveRequests = requests;
    renderAdminAttendanceUsers();
    renderAdminLeaveRequests();
  } catch (error) {
    state.adminAttendanceUsers = [];
    state.adminLeaveRequests = [];
    $("#adminAttendanceRows").innerHTML = "";
    $("#adminAttendanceError").textContent = error.message;
    renderAdminLeaveRequests();
  }
}

function renderAdminAttendanceUsers() {
  $("#adminAttendanceRows").innerHTML = state.adminAttendanceUsers.map((user) => `<tr>
    <td>${accountCell(user)}</td>
    <td>${esc(user.role)}</td>
    <td><span class="status-badge" data-status="${esc(user.account_status)}">${esc(user.account_status)}</span></td>
    <td><button type="button" data-open-attendance="${user.id}">View month</button></td>
  </tr>`).join("") || '<tr><td colspan="4">No manager, member, or viewer accounts found.</td></tr>';
}

function renderAdminLeaveRequests() {
  const requests = state.adminLeaveRequests.filter((request) => request.status === "pending");
  $("#adminLeaveCount").textContent = String(requests.length);
  const badge = $("#pendingLeaveBadge");
  badge.textContent = String(requests.length);
  badge.hidden = requests.length === 0;
  $("#adminLeaveRequests").innerHTML = requests.map((request) => `
    <article class="admin-leave-request">
      <div class="admin-leave-request-account">${accountCell(request)} <span class="role-label">${esc(request.role || "")}</span></div>
      <p><strong>${esc(request.leave_date)}</strong> · ${esc(request.reason)}</p>
      <div class="leave-review-actions">
        <button type="button" data-review-leave="${request.id}" data-review-status="approved">Approve</button>
        <button type="button" data-review-leave="${request.id}" data-review-status="rejected">Reject</button>
      </div>
    </article>`).join("") || '<p class="attendance-empty">There are no pending leave requests.</p>';
}

$("#adminAttendanceRows").onclick = async (event) => {
  const button = event.target.closest("[data-open-attendance]");
  if (!button) return;
  const user = state.adminAttendanceUsers.find((item) => Number(item.id) === Number(button.dataset.openAttendance));
  if (user) await openAttendance(user, true);
};

async function reviewLeaveRequest(button) {
  try {
    await api(`/admin/attendance/leave-requests/${button.dataset.reviewLeave}`, {
      method: "PATCH",
      body: { status: button.dataset.reviewStatus },
    });
    toast(button.dataset.reviewStatus === "approved" ? "Leave approved" : "Leave rejected");
    await loadAdminAttendance();
    if ($("#attendanceDialog").open) await loadAttendanceMonth();
  } catch (error) {
    toast(error.message, true);
  }
}

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-review-leave]");
  if (!button) return;
  await reviewLeaveRequest(button);
});

function renderUserStatuses() {
  const records = state.userStatuses.filter((record) =>
    state.statusFilter === "all" || record.session_status === state.statusFilter);
  if (!records.length) {
    const emptyMessage = state.userStatuses.length
      ? `No ${state.statusFilter} users found.`
      : "No manager, member, or viewer accounts found.";
    $("#userStatusRows").innerHTML = `<tr><td colspan="9">${emptyMessage}</td></tr>`;
    return;
  }
  $("#userStatusRows").innerHTML = records.map((record) => {
    const status = record.status.toLowerCase();
    const expanded = state.expandedStatusUsers.has(record.id);
    const logoutAt = record.session_status === "active"
      ? "Still signed in"
      : (record.ended_at
        ? `${formatRecordTime(record.ended_at)}${record.logout_at ? "" : " (expired)"}`
        : "—");
    const restrictionLabel = record.action_until
      ? formatRemaining(record.action_until)
      : (record.account_action ? "Indefinite" : "");
    const badgeLabel = restrictionLabel
      ? `${record.status} · ${restrictionLabel}`
      : record.status;
    const activeAction = record.account_action;
    const actionColumnLabels = { inactive: "Inactive", delete: "Delete", block: "Block" };
    const actions = [
      ["inactive", activeAction === "inactive" ? "Reactivate" : "Inactive"],
      ["delete", activeAction === "delete" ? "Restore / Reappoint" : "Delete"],
      ["block", activeAction === "block" ? "Unblock" : "Block"],
    ].map(([action, label]) => {
      if (activeAction && activeAction !== action) return `<td data-label="${actionColumnLabels[action]}">—</td>`;
      if (activeAction === action) {
        return `<td data-label="${actionColumnLabels[action]}"><button type="button" data-lift-action="${action}" data-user-id="${record.id}">${label}</button></td>`;
      }
      return `<td data-label="${actionColumnLabels[action]}"><button type="button" class="moderation-action" data-action="${action}" data-user-id="${record.id}">${label}</button></td>`;
    }).join("");
    const userRow = `<tr>
      <td data-label="Account"><div class="status-account-cell">
        ${accountCell(record)}
        <button type="button" class="session-toggle" data-session-toggle="${record.id}" aria-expanded="${expanded}">
          ${expanded ? "Hide sessions" : `View sessions (${record.session_count})`}
        </button>
      </div></td>
      <td data-label="Role">${esc(record.role)}</td>
      <td data-label="Status"><span class="status-badge" data-status="${esc(status)}">${esc(badgeLabel)}</span></td>
      <td data-label="Logged in">${record.login_at ? esc(formatRecordTime(record.login_at)) : "—"}</td>
      <td data-label="Logged out">${esc(logoutAt)}</td>
      <td data-label="Duration">${record.duration_seconds == null ? "—" : formatDuration(record.duration_seconds)}</td>
      ${actions}
    </tr>`;
    return userRow + (expanded
      ? `<tr class="status-session-row"><td colspan="9">${renderStatusSessions(record)}</td></tr>`
      : "");
  }).join("");
}

function renderStatusSessions(record) {
  const userId = record.id;
  if (state.statusSessionLoading.has(userId)) return `<p>Loading session entries…</p>`;
  if (state.statusSessionErrors.has(userId)) {
    return `<p class="error" role="alert">${esc(state.statusSessionErrors.get(userId))}</p>`;
  }
  const sessions = state.statusSessions.get(userId);
  if (!sessions) return `<p>Loading session entries…</p>`;
  if (!sessions.length) return `<p>No login entries recorded in the last 30 days.</p>`;
  const dailyCounts = new Map();
  sessions.forEach((session) => dailyCounts.set(session.login_day, session.daily_entry_count));
  const dailySummary = [...dailyCounts.entries()]
    .map(([day, count]) => `<span>${esc(day)} UTC: ${count}</span>`)
    .join("");
  const rows = sessions.map((session) => `<tr>
    <td>${session.entry_number}</td>
    <td>${esc(session.role)}</td>
    <td>${esc(formatRecordTime(session.login_at))}</td>
    <td>${session.logout_at
      ? esc(formatRecordTime(session.logout_at))
      : session.ended_at ? `${esc(formatRecordTime(session.ended_at))} (expired)` : "Still signed in"}</td>
    <td>${session.duration_seconds == null ? "—" : formatDuration(session.duration_seconds)}</td>
    <td>${session.daily_entry_count}</td>
  </tr>`).join("");
  return `<section class="status-session-detail" aria-label="Individual session history for ${esc(record.username)}">
    <h3>Individual login/logout entries</h3>
    <p class="daily-entry-counts"><strong>Daily login counts (UTC):</strong> ${dailySummary}</p>
    <div class="status-session-table-wrap"><table class="status-session-table">
      <thead><tr><th>Entry #</th><th>Role</th><th>Logged in</th><th>Logged out</th><th>Duration</th><th>Entries that day</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </section>`;
}

function formatRemaining(value) {
  const remaining = Math.max(0, Math.ceil((Date.parse(value) - Date.now()) / 1000));
  if (!Number.isFinite(remaining)) return "Timed";
  if (remaining === 0) return "Expiring";
  const days = Math.floor(remaining / 86400);
  const hours = Math.floor((remaining % 86400) / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

async function loadUserStatuses() {
  $("#userStatusError").textContent = "";
  $("#userStatusRows").innerHTML = `<tr><td colspan="9">Loading status…</td></tr>`;
  if (!can("user:manage")) {
    state.userStatuses = [];
    $("#userStatusRows").innerHTML = "";
    $("#userStatusError").textContent = "You don't have permission to view user status.";
    return;
  }
  try {
    state.userStatuses = await api("/admin/user-status");
    renderUserStatuses();
  } catch (error) {
    state.userStatuses = [];
    $("#userStatusRows").innerHTML = "";
    $("#userStatusError").textContent = error.status === 403
      ? "You don't have permission to view user status."
      : error.message;
  }
}

async function loadStatusSessions(userId) {
  state.statusSessionLoading.add(userId);
  state.statusSessionErrors.delete(userId);
  renderUserStatuses();
  try {
    state.statusSessions.set(userId, await api(`/admin/users/${userId}/sessions`));
  } catch (error) {
    state.statusSessionErrors.set(userId, error.message);
  } finally {
    state.statusSessionLoading.delete(userId);
    renderUserStatuses();
  }
}

async function refreshUserStatus({ collapseSessions = false } = {}) {
  const expandedUsers = [...state.expandedStatusUsers];
  if (collapseSessions) {
    state.expandedStatusUsers.clear();
    state.statusSessionLoading.clear();
  }
  state.statusSessions.clear();
  state.statusSessionErrors.clear();
  if (collapseSessions) renderUserStatuses();
  await loadUserStatuses();
  if (expandedUsers.length) await Promise.all(expandedUsers.map((userId) => loadStatusSessions(userId)));
}

async function toggleStatusSessions(userId) {
  if (state.expandedStatusUsers.has(userId)) {
    state.expandedStatusUsers.delete(userId);
    renderUserStatuses();
    return;
  }
  state.expandedStatusUsers.add(userId);
  state.statusSessions.delete(userId);
  renderUserStatuses();
  await loadStatusSessions(userId);
}

document.querySelectorAll("[data-status-filter]").forEach((button) => {
  button.onclick = () => {
    state.statusFilter = button.dataset.statusFilter;
    document.querySelectorAll("[data-status-filter]").forEach((filterButton) => {
      filterButton.setAttribute("aria-pressed", String(filterButton === button));
    });
    renderUserStatuses();
  };
});

$("#statusBtn").onclick = async () => {
  $("#statusDialog").showModal();
  await loadUserStatuses();
};
$("#statusRefresh").onclick = () => refreshUserStatus({ collapseSessions: true });
$("#statusClose").onclick = () => $("#statusDialog").close();

let moderationTarget = null;
const moderationDurationInputs = ["#moderationDays", "#moderationHours", "#moderationMinutes"];

function openModerationDialog(userId, action) {
  const record = state.userStatuses.find((item) => item.id === Number(userId));
  if (!record) return;
  moderationTarget = { userId: record.id, action };
  const labels = { inactive: "Inactive", delete: "Delete", block: "Block" };
  $("#moderationTitle").textContent = `${labels[action]} ${record.username}`;
  $("#moderationDescription").textContent = action === "inactive"
    ? "This immediately signs the user out. Add a duration to prevent signing in again until it expires."
    : `This immediately signs the user out and prevents access until the duration expires or an administrator lifts the restriction.`;
  $("#moderationDays").value = action === "inactive" ? "0" : "1";
  $("#moderationHours").value = "0";
  $("#moderationMinutes").value = "0";
  $("#moderationIndefinite").checked = false;
  $("#moderationIndefinite").onchange = () => {
    if ($("#moderationIndefinite").checked) {
      moderationDurationInputs.forEach((selector) => { $(selector).value = "0"; });
    }
    moderationDurationInputs.forEach((selector) => {
      $(selector).disabled = $("#moderationIndefinite").checked;
    });
  };
  moderationDurationInputs.forEach((selector) => { $(selector).disabled = false; });
  $("#moderationError").textContent = "";
  $("#moderationDialog").showModal();
}

$("#userStatusRows").onclick = async (event) => {
  const sessionsButton = event.target.closest("[data-session-toggle]");
  if (sessionsButton) {
    await toggleStatusSessions(Number(sessionsButton.dataset.sessionToggle));
    return;
  }
  const actionButton = event.target.closest("[data-action]");
  if (actionButton) {
    openModerationDialog(actionButton.dataset.userId, actionButton.dataset.action);
    return;
  }
  const liftButton = event.target.closest("[data-lift-action]");
  if (!liftButton) return;
  const action = liftButton.dataset.liftAction;
  try {
    await api(`/admin/users/${liftButton.dataset.userId}/restore`, { method: "POST" });
    toast(action === "delete" ? "Account restored" : action === "block" ? "Account unblocked" : "Account reactivated");
    await refreshUserStatus();
  } catch (error) {
    toast(error.message, true);
  }
};

$("#moderationForm").onsubmit = async (event) => {
  event.preventDefault();
  if (!moderationTarget) return;
  const body = {
    action: moderationTarget.action,
    days: Number($("#moderationDays").value),
    hours: Number($("#moderationHours").value),
    minutes: Number($("#moderationMinutes").value),
    indefinite: $("#moderationIndefinite").checked,
  };
  try {
    await api(`/admin/users/${moderationTarget.userId}/moderation`, { method: "POST", body });
    $("#moderationDialog").close();
    moderationTarget = null;
    toast("Account action applied");
    await refreshUserStatus();
  } catch (error) {
    $("#moderationError").textContent = error.message;
  }
};
$("#moderationCancel").onclick = () => {
  moderationTarget = null;
  $("#moderationDialog").close();
};
$("#moderationBack").onclick = () => $("#moderationDialog").close();
$("#moderationDialog").addEventListener("close", () => { moderationTarget = null; });
$("#requisitionDialog").addEventListener("close", () => $("#requisitionForm").reset());
$("#promotionClose").onclick = () => $("#promotionContinue").click();

setInterval(() => {
  if (!$("#statusDialog").open) return;
  const timedActions = state.userStatuses.filter((record) => record.action_until);
  if (timedActions.some((record) => Date.parse(record.action_until) <= Date.now())) {
    loadUserStatuses();
  } else if (timedActions.length) {
    renderUserStatuses();
  }
}, 60000);

$("#teamRows").onchange = async (e) => {
  const sel = e.target.closest("select"); if (!sel) return;
  try { await api(`/users/${sel.dataset.uid}/role`, { method: "PATCH", body: { role: sel.value } }); toast("Role updated"); }
  catch (err) { toast(err.message, true); await loadUsers(); renderTeam(); }
};
$("#teamRows").onclick = async (e) => {
  const btn = e.target.closest("[data-reset-uid]"); if (!btn) return;
  try {
    const r = await api(`/users/${btn.dataset.resetUid}/reset-code`, { method: "POST" });
    toast(`Reset code for user: ${r.code}`, false);
  } catch (err) { toast(err.message, true); }
};

/* ---------------------------------------------------------- boot */
async function restoreSession() {
  const token = localStorage.getItem("token");
  if (!token) {
    state.token = null;
    $("#authLoading").hidden = true;
    $("#auth").hidden = false;
    return;
  }
  state.token = token;
  state.me = null;
  $("#auth").hidden = true;
  $("#app").hidden = true;
  $("#authLoading").hidden = false;
  $("#authLoadingMessage").textContent = "Checking your saved session…";
  $("#authRetry").hidden = true;
  let validated = false;
  try {
    state.me = await api("/me");
    validated = true;
    localStorage.setItem("user", JSON.stringify(state.me));
    if (!localStorage.getItem(LOGIN_AT_KEY)) localStorage.setItem(LOGIN_AT_KEY, String(Date.now()));
    await start();
  } catch (error) {
    if (!localStorage.getItem("token") || (!validated && [401, 403, 423].includes(error.status))) {
      state.token = null;
      state.me = null;
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      localStorage.removeItem(LOGIN_AT_KEY);
      $("#authLoading").hidden = true;
      $("#auth").hidden = false;
    } else {
      document.body.classList.remove("app-active");
      $("#app").hidden = true;
      $("#auth").hidden = true;
      $("#authLoading").hidden = false;
      $("#authLoadingMessage").textContent = `Couldn't validate your saved session: ${error.message}`;
      $("#authRetry").hidden = false;
    }
  }
}

$("#authRetry").onclick = restoreSession;
restoreSession();
