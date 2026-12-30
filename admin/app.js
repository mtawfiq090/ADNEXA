"use strict";

const API = (window.ADNEXA_API_URL || "https://adnexa.onrender.com") + "/api/admin";

const $ = id => document.getElementById(id);

let token = localStorage.getItem("adnexa_admin_token") || "";
let currentUser = null;

async function request(path, options = {}) {
  const response = await fetch(API + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 401 && path !== "/login") {
    logout();
  }

  if (!response.ok) {
    throw new Error(data.message || "خطا در ارتباط با سرور");
  }

  return data;
}

function showNotice(message) {
  $("notice").textContent = message;
  $("notice").classList.remove("hidden");
}

function hideNotice() {
  $("notice").classList.add("hidden");
}

function showLoginError(message) {
  $("loginMessage").textContent = message;
}

function isSuper() {
  return currentUser?.role === "superadmin";
}

function setPage(name) {
  document.querySelectorAll(".page").forEach(p => p.classList.add("hidden"));

  $("page-" + name).classList.remove("hidden");

  document.querySelectorAll("#nav button").forEach(b => {
    b.classList.toggle("active", b.dataset.page === name);
  });

  const titles = {
    dashboard: "داشبورد",
    users: "مدیریت کاربران",
    listings: "مدیریت آگهی‌ها",
    activity: "گزارش و فعالیت‌ها",
    payments: "مدیریت پرداخت‌ها",
    managers: "مدیریت مدیران"
  };

  $("pageTitle").textContent = titles[name] || "مدیریت";
  hideNotice();

  if (name === "dashboard") loadDashboard();
  if (name === "users") loadUsers();
  if (name === "listings") loadListings();
  if (name === "payments") loadPayments();
  if (name === "activity") loadActivity();
  if (name === "managers") loadManagers();
}

function logout() {
  localStorage.removeItem("adnexa_admin_token");
  token = "";
  currentUser = null;

  $("appView").classList.add("hidden");
  $("loginView").classList.remove("hidden");
}

async function boot() {
  if (!token) return;

  try {
    const data = await request("/me");

    currentUser = data.user;

    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");

    $("identity").textContent = currentUser.name || currentUser.email;

    $("roleBadge").textContent = isSuper() ? "مدیر اصلی" : "مدیر";

    document.querySelectorAll("[data-super],.super-only").forEach(el => {
      el.classList.toggle("hidden", !isSuper());
    });

    document.querySelectorAll("#nav button").forEach(btn => {
      btn.onclick = () => setPage(btn.dataset.page);
    });

    setPage("dashboard");

  } catch (error) {
    logout();
    showLoginError(error.message);
  }
}

/* LOGIN */

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();

  showLoginError("");

  try {
    const data = await request("/login", {
      method: "POST",
      body: JSON.stringify({
        email: $("email").value.trim().toLowerCase(),
        password: $("password").value
      })
    });

    token = data.token;

    localStorage.setItem("adnexa_admin_token", token);

    await boot();

  } catch (error) {
    showLoginError(error.message);
  }
});

$("logout").addEventListener("click", logout);

/* DASHBOARD */

async function loadDashboard() {
  try {
    const d = await request("/dashboard");

    $("statUsers").textContent = d.stats.users;
    $("statListings").textContent = d.stats.listings;
    $("statPending").textContent = d.stats.pendingListings;

    if (isSuper() && $("statAdmins")) {
      $("statAdmins").textContent = d.stats.admins;
    }

  } catch (error) {
    showNotice(error.message);
  }
}

/* USERS */

async function loadUsers() {
  try {
    const d = await request("/users");

    $("usersRows").innerHTML = d.users.map(u => `
      <tr>
        <td>${esc((u.first_name || "") + " " + (u.last_name || ""))}</td>
        <td>${esc(u.email)}</td>
        <td><span class="pill ${esc(u.status)}">${esc(u.status)}</span></td>
        <td>${date(u.created_at)}</td>
        <td>
          <button class="action ${u.status === "active" ? "danger" : ""}"
            data-user="${u.id}"
            data-status="${u.status === "active" ? "suspended" : "active"}">
            ${u.status === "active" ? "تعلیق حساب" : "فعال‌سازی"}
          </button>
        </td>
      </tr>
    `).join("") || emptyRow(5);

    $("usersRows").querySelectorAll("[data-user]").forEach(button => {
      button.addEventListener("click", async () => {
        if (!confirm("وضعیت این حساب تغییر کند؟")) return;

        try {
          await request(`/users/${button.dataset.user}/status`, {
            method: "PATCH",
            body: JSON.stringify({ status: button.dataset.status })
          });

          loadUsers();

        } catch (error) {
          showNotice(error.message);
        }
      });
    });

  } catch (error) {
    showNotice(error.message);
  }
}

/* LISTINGS */

async function loadListings() {
  try {
    const d = await request("/listings");

    $("listingsRows").innerHTML = d.listings.map(l => `
      <tr>
        <td>${esc(l.title)}</td>
        <td>${esc(l.owner_email || "—")}</td>
        <td>${esc([l.city, l.country].filter(Boolean).join("، "))}</td>
        <td><span class="pill ${esc(l.status)}">${esc(l.status)}</span></td>
        <td>
          <button class="action" data-listing="${l.id}" data-status="approved">تأیید</button>
          <button class="action danger" data-listing="${l.id}" data-status="rejected">رد</button>
        </td>
      </tr>
    `).join("") || emptyRow(5);

    $("listingsRows").querySelectorAll("[data-listing]").forEach(button => {
      button.addEventListener("click", async () => {
        try {
          await request(`/listings/${button.dataset.listing}/status`, {
            method: "PATCH",
            body: JSON.stringify({ status: button.dataset.status })
          });

          loadListings();

        } catch (error) {
          showNotice(error.message);
        }
      });
    });

  } catch (error) {
    showNotice(error.message);
  }
}
/* PAYMENTS */

async function loadPayments() {
  try {
    const d = await request("/payments");

    $("paymentsRows").innerHTML = d.payments.map(p => `
      <tr>
        <td>${esc(p.buyer_email || "—")}</td>
        <td>${esc(p.plan_name || "—")}</td>
        <td>${esc(p.amount_usd)}</td>
        <td>${esc(p.amount)}</td>
        <td>${esc(p.payment_status)}</td>
        <td>${esc(p.transaction_hash || "—")}</td>
        <td>${date(p.created_at)}</td>
      </tr>
    `).join("") || emptyRow(7);

  } catch (error) {
    showNotice(error.message);
  }
}
/* ACTIVITY */

async function loadActivity() {
  try {
    const d = await request("/activity");

    $("activityScope").textContent = isSuper()
      ? "نمایش فعالیت همه مدیران"
      : "فقط فعالیت‌های حساب خودتان";

    $("activityRows").innerHTML = d.activities.map(a => `
      <tr>
        <td>${esc(a.action)}</td>
        <td>${esc(JSON.stringify(a.details || {}))}</td>
        <td>${date(a.created_at)}</td>
        <td class="${isSuper() ? "" : "hidden"}">${esc(a.admin_email || "")}</td>
      </tr>
    `).join("") || emptyRow(4);

  } catch (error) {
    showNotice(error.message);
  }
}

/* MANAGERS */

async function loadManagers() {
  if (!isSuper()) return;

  try {
    const d = await request("/managers");

    $("managersRows").innerHTML = d.managers.map(m => `
      <tr>
        <td>${esc((m.first_name || "") + " " + (m.last_name || ""))}</td>
        <td>${esc(m.email)}</td>
        <td>${m.role === "superadmin" ? "مدیر اصلی" : "مدیر"}</td>
        <td><span class="pill ${esc(m.status)}">${esc(m.status)}</span></td>
        <td>
          ${m.role === "manager" ? `
            <button class="action ${m.status === "active" ? "danger" : ""}"
              data-manager="${m.id}"
              data-status="${m.status === "active" ? "suspended" : "active"}">
              ${m.status === "active" ? "تعلیق" : "فعال‌سازی"}
            </button>
          ` : "—"}
        </td>
      </tr>
    `).join("") || emptyRow(5);

    $("managersRows").querySelectorAll("[data-manager]").forEach(button => {
      button.addEventListener("click", async () => {
        try {
          await request(`/managers/${button.dataset.manager}/status`, {
            method: "PATCH",
            body: JSON.stringify({ status: button.dataset.status })
          });

          loadManagers();

        } catch (error) {
          showNotice(error.message);
        }
      });
    });

  } catch (error) {
    showNotice(error.message);
  }
}

/* CREATE MANAGER */

$("managerForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = new FormData(event.target);
  const body = Object.fromEntries(form.entries());

  try {
    await request("/managers", {
      method: "POST",
      body: JSON.stringify(body)
    });

    event.target.reset();

    showNotice("مدیر جدید ساخته شد.");

    loadManagers();

  } catch (error) {
    showNotice(error.message);
  }
});

/* BUTTONS */

$("reloadUsers").addEventListener("click", loadUsers);
$("reloadListings").addEventListener("click", loadListings);
$("reloadActivity").addEventListener("click", loadActivity);
$("reloadPayments").addEventListener("click", loadPayments);

/* HELPERS */

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char]));
}

function date(value) {
  return value ? new Date(value).toLocaleString("fa-IR") : "—";
}

function emptyRow(count) {
  return `<tr><td colspan="${count}">موردی برای نمایش وجود ندارد.</td></tr>`;
}

boot();
