const API = (window.ADNEXA_API_URL || "https://adnexa.onrender.com") + "/api/admin";
const $ = (id) => document.getElementById(id);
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
  if (response.status === 401) logout();
  if (!response.ok) throw new Error(data.message || "خطا در ارتباط با سرور");
  return data;
}
function showNotice(message) { $("notice").textContent = message; $("notice").classList.remove("hidden"); }
function hideNotice() { $("notice").classList.add("hidden"); }
function setPage(name) {
  document.querySelectorAll(".page").forEach(p => p.classList.add("hidden"));
  $("page-" + name).classList.remove("hidden");
  document.querySelectorAll("#nav button").forEach(b => b.classList.toggle("active", b.dataset.page === name));
  const titles = {dashboard:"داشبورد",users:"مدیریت کاربران",listings:"مدیریت آگهی‌ها",activity:"گزارش و فعالیت‌ها",managers:"مدیریت مدیران"};
  $("pageTitle").textContent = titles[name] || "مدیریت";
  hideNotice();
  if (name === "dashboard") loadDashboard();
  if (name === "users") loadUsers();
  if (name === "listings") loadListings();
  if (name === "activity") loadActivity();
  if (name === "managers") loadManagers();
}
function logout() {
  localStorage.removeItem("adnexa_admin_token"); token = ""; currentUser = null;
  $("appView").classList.add("hidden"); $("loginView").classList.remove("hidden");
}
async function boot() {
  if (!token) return;
  try {
    const data = await request("/me");
    currentUser = data.user;
    $("loginView").classList.add("hidden"); $("appView").classList.remove("hidden");
    $("identity").textContent = currentUser.name || currentUser.email;
    const isSuper = currentUser.role === "super_admin";
    $("roleBadge").textContent = isSuper ? "مدیر اصلی" : "مدیر";
    document.querySelectorAll("[data-super],.super-only").forEach(el => el.classList.toggle("hidden", !isSuper));
    document.querySelectorAll("#nav button").forEach(btn => btn.addEventListener("click", () => setPage(btn.dataset.page)));
    setPage("dashboard");
  } catch (e) { showLoginError(e.message); }
}
function showLoginError(message) { $("loginMessage").textContent = message; }
$("loginForm").addEventListener("submit", async e => {
  e.preventDefault(); showLoginError("");
  try {
    const data = await request("/login", {method:"POST", body:JSON.stringify({email:$("email").value,password:$("password").value})});
    token = data.token; localStorage.setItem("adnexa_admin_token", token); await boot();
  } catch (err) { showLoginError(err.message); }
});
$("logout").addEventListener("click", logout);

async function loadDashboard() {
  try {
    const d = await request("/dashboard");
    $("statUsers").textContent = d.stats.users;
    $("statListings").textContent = d.stats.listings;
    $("statPending").textContent = d.stats.pendingListings;
    if (currentUser.role === "super_admin") $("statAdmins").textContent = d.stats.admins;
  } catch (e) { showNotice(e.message); }
}
async function loadUsers() {
  try {
    const d = await request("/users");
    $("usersRows").innerHTML = d.users.map(u => `<tr><td>${esc((u.first_name||"")+" "+(u.last_name||""))}</td><td>${esc(u.email)}</td><td><span class="pill ${u.status}">${esc(u.status)}</span></td><td>${date(u.created_at)}</td><td><button class="action ${u.status==="active"?"danger":""}" data-user="${u.id}" data-status="${u.status==="active"?"blocked":"active"}">${u.status==="active"?"مسدودسازی":"فعال‌سازی"}</button></td></tr>`).join("") || emptyRow(5);
    $("usersRows").querySelectorAll("[data-user]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("وضعیت این حساب تغییر کند؟")) return;
      try { await request(`/users/${b.dataset.user}/status`, {method:"PATCH",body:JSON.stringify({status:b.dataset.status})}); loadUsers(); }
      catch(e){showNotice(e.message);}
    }));
  } catch(e){showNotice(e.message);}
}
async function loadListings() {
  try {
    const d = await request("/listings");
    $("listingsRows").innerHTML = d.listings.map(l => `<tr><td>${esc(l.title)}</td><td>${esc(l.owner_email||"—")}</td><td>${esc([l.city,l.country].filter(Boolean).join("، "))}</td><td><span class="pill ${esc(l.status)}">${esc(l.status)}</span></td><td><button class="action" data-listing="${l.id}" data-status="approved">تأیید</button><button class="action danger" data-listing="${l.id}" data-status="rejected">رد</button></td></tr>`).join("") || emptyRow(5);
    $("listingsRows").querySelectorAll("[data-listing]").forEach(b => b.addEventListener("click", async () => {
      try { await request(`/listings/${b.dataset.listing}/status`, {method:"PATCH",body:JSON.stringify({status:b.dataset.status})}); loadListings(); }
      catch(e){showNotice(e.message);}
    }));
  } catch(e){showNotice(e.message);}
}
async function loadActivity() {
  try {
    const d = await request("/activity");
    $("activityScope").textContent = currentUser.role === "super_admin" ? "نمایش فعالیت همه مدیران" : "فقط فعالیت‌ها و گزارش‌های ثبت‌شده توسط حساب خودتان";
    $("activityRows").innerHTML = d.activities.map(a => `<tr><td>${esc(a.action)}</td><td>${esc(JSON.stringify(a.details||{}))}</td><td>${date(a.created_at)}</td><td class="${currentUser.role==="super_admin"?"":"hidden"}">${esc(a.actor_email||"")}</td></tr>`).join("") || emptyRow(4);
  } catch(e){showNotice(e.message);}
}
async function loadManagers() {
  if (currentUser.role !== "super_admin") return;
  try {
    const d = await request("/managers");
    $("managersRows").innerHTML = d.managers.map(m => `<tr><td>${esc((m.first_name||"")+" "+(m.last_name||""))}</td><td>${esc(m.email)}</td><td>${m.role==="super_admin"?"مدیر اصلی":"مدیر"}</td><td><span class="pill ${m.status}">${esc(m.status)}</span></td><td>${m.role==="manager"?`<button class="action ${m.status==="active"?"danger":""}" data-manager="${m.id}" data-status="${m.status==="active"?"blocked":"active"}">${m.status==="active"?"مسدودسازی":"فعال‌سازی"}</button>`:"—"}</td></tr>`).join("") || emptyRow(5);
    $("managersRows").querySelectorAll("[data-manager]").forEach(b => b.addEventListener("click", async () => {
      try { await request(`/managers/${b.dataset.manager}/status`, {method:"PATCH",body:JSON.stringify({status:b.dataset.status})}); loadManagers(); }
      catch(e){showNotice(e.message);}
    }));
  } catch(e){showNotice(e.message);}
}
$("managerForm").addEventListener("submit", async e => {
  e.preventDefault();
  const form = new FormData(e.target); const body = Object.fromEntries(form.entries());
  try { await request("/managers",{method:"POST",body:JSON.stringify(body)}); e.target.reset(); showNotice("مدیر جدید ساخته شد."); loadManagers(); }
  catch(err){showNotice(err.message);}
});
$("reloadUsers").addEventListener("click",loadUsers);
$("reloadListings").addEventListener("click",loadListings);
$("reloadActivity").addEventListener("click",loadActivity);
function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function date(v){return v?new Date(v).toLocaleString("fa-IR"):"—";}
function emptyRow(n){return `<tr><td colspan="${n}">موردی برای نمایش وجود ندارد.</td></tr>`;}
boot();
