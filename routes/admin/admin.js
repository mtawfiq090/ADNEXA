"use strict";

const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("../../db");

const router = express.Router();

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return res.status(401).json({ success: false, message: "ورود لازم است." });

  try {
    req.adminUser = jwt.verify(token, process.env.JWT_SECRET);
    if (!["super_admin", "manager"].includes(req.adminUser.role)) {
      return res.status(403).json({ success: false, message: "دسترسی مدیر ندارید." });
    }
    next();
  } catch {
    return res.status(401).json({ success: false, message: "نشست نامعتبر یا منقضی شده است." });
  }
}

function onlySuperAdmin(req, res, next) {
  if (req.adminUser.role !== "super_admin") {
    return res.status(403).json({ success: false, message: "این بخش فقط برای مدیر اصلی است." });
  }
  next();
}

async function logActivity(actorId, action, details = {}) {
  await pool.query(
    `INSERT INTO admin_activity_logs (actor_id, action, details)
     VALUES ($1, $2, $3::jsonb)`,
    [actorId, action, JSON.stringify(details)]
  );
}

// Login is restricted to accounts explicitly assigned an administrative role.
router.post("/login", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!email || !password) return res.status(400).json({ success: false, message: "ایمیل و رمز عبور الزامی است." });

    const result = await pool.query(
      `SELECT id, first_name, last_name, email, password_hash, role, status
       FROM users WHERE email = $1 AND role IN ('super_admin','manager') LIMIT 1`,
      [email]
    );
    if (!result.rows.length) return res.status(401).json({ success: false, message: "اطلاعات ورود صحیح نیست." });

    const user = result.rows[0];
    if (user.status !== "active") return res.status(403).json({ success: false, message: "حساب مدیر غیرفعال است." });

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ success: false, message: "اطلاعات ورود صحیح نیست." });

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
      throw new Error("JWT_SECRET must be at least 32 characters");
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "8h" }
    );
    await logActivity(user.id, "admin_login", {});
    res.json({
      success: true,
      token,
      user: { id: user.id, name: `${user.first_name || ""} ${user.last_name || ""}`.trim(), email: user.email, role: user.role }
    });
  } catch (error) {
    console.error("Admin login:", error.message);
    res.status(500).json({ success: false, message: "ورود انجام نشد." });
  }
});

router.get("/me", auth, async (req, res) => {
  const result = await pool.query(
    `SELECT id, first_name, last_name, email, role, status
     FROM users WHERE id = $1 LIMIT 1`,
    [req.adminUser.id]
  );
  if (!result.rows.length || result.rows[0].status !== "active") {
    return res.status(401).json({ success: false, message: "حساب مدیر فعال نیست." });
  }
  const u = result.rows[0];
  res.json({ success: true, user: { id: u.id, name: `${u.first_name || ""} ${u.last_name || ""}`.trim(), email: u.email, role: u.role } });
});

router.get("/dashboard", auth, async (req, res) => {
  try {
    const [users, listings, pending] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS count FROM users"),
      pool.query("SELECT COUNT(*)::int AS count FROM listings"),
      pool.query("SELECT COUNT(*)::int AS count FROM listings WHERE status = 'pending'")
    ]);
    const result = {
      users: users.rows[0].count,
      listings: listings.rows[0].count,
      pendingListings: pending.rows[0].count
    };
    if (req.adminUser.role === "super_admin") {
      const admins = await pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role IN ('super_admin','manager')");
      result.admins = admins.rows[0].count;
    }
    res.json({ success: true, stats: result });
  } catch (error) {
    console.error("Admin dashboard:", error.message);
    res.status(500).json({ success: false, message: "آمار بارگذاری نشد." });
  }
});

// Managers may manage ordinary user accounts, but cannot alter administrative accounts.
router.get("/users", auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, first_name, last_name, email, role, status, email_verified, created_at
       FROM users
       WHERE role NOT IN ('super_admin','manager')
       ORDER BY created_at DESC NULLS LAST LIMIT 200`
    );
    res.json({ success: true, users: result.rows });
  } catch (error) {
    console.error("Admin users:", error.message);
    res.status(500).json({ success: false, message: "کاربران بارگذاری نشدند." });
  }
});

router.patch("/users/:id/status", auth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;
    if (!Number.isSafeInteger(id) || id < 1 || !["active", "blocked"].includes(status)) {
      return res.status(400).json({ success: false, message: "درخواست نامعتبر است." });
    }
    const result = await pool.query(
      `UPDATE users SET status = $1, updated_at = NOW()
       WHERE id = $2 AND role NOT IN ('super_admin','manager')
       RETURNING id, email, status`,
      [status, id]
    );
    if (!result.rows.length) return res.status(404).json({ success: false, message: "کاربر پیدا نشد." });
    await logActivity(req.adminUser.id, "user_status_changed", { targetUserId: id, status });
    res.json({ success: true, user: result.rows[0] });
  } catch (error) {
    console.error("User status:", error.message);
    res.status(500).json({ success: false, message: "وضعیت کاربر تغییر نکرد." });
  }
});

router.get("/listings", auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT l.id, l.title, l.description, l.status, l.country, l.city,
              l.created_at, u.email AS owner_email
       FROM listings l LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.created_at DESC LIMIT 200`
    );
    res.json({ success: true, listings: result.rows });
  } catch (error) {
    console.error("Admin listings:", error.message);
    res.status(500).json({ success: false, message: "آگهی‌ها بارگذاری نشدند." });
  }
});

router.patch("/listings/:id/status", auth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;
    if (!Number.isSafeInteger(id) || id < 1 || !["approved", "rejected", "pending"].includes(status)) {
      return res.status(400).json({ success: false, message: "درخواست نامعتبر است." });
    }
    const result = await pool.query(
      `UPDATE listings SET status = $1 WHERE id = $2 RETURNING id, title, status`,
      [status, id]
    );
    if (!result.rows.length) return res.status(404).json({ success: false, message: "آگهی پیدا نشد." });
    await logActivity(req.adminUser.id, "listing_status_changed", { listingId: id, status });
    res.json({ success: true, listing: result.rows[0] });
  } catch (error) {
    console.error("Listing status:", error.message);
    res.status(500).json({ success: false, message: "وضعیت آگهی تغییر نکرد." });
  }
});

// Each manager sees only their own activity. The super admin can see all.
router.get("/activity", auth, async (req, res) => {
  try {
    const isSuper = req.adminUser.role === "super_admin";
    const result = isSuper
      ? await pool.query(
          `SELECT a.id, a.actor_id, a.action, a.details, a.created_at,
                  u.email AS actor_email
           FROM admin_activity_logs a
           LEFT JOIN users u ON u.id = a.actor_id
           ORDER BY a.created_at DESC LIMIT 300`
        )
      : await pool.query(
          `SELECT id, actor_id, action, details, created_at
           FROM admin_activity_logs
           WHERE actor_id = $1
           ORDER BY created_at DESC LIMIT 100`,
          [req.adminUser.id]
        );
    res.json({ success: true, activities: result.rows });
  } catch (error) {
    console.error("Admin activity:", error.message);
    res.status(500).json({ success: false, message: "فعالیت‌ها بارگذاری نشدند." });
  }
});

// Manager creation, administrative roles and global settings are super-admin only.
router.get("/managers", auth, onlySuperAdmin, async (req, res) => {
  const result = await pool.query(
    `SELECT id, first_name, last_name, email, role, status, created_at
     FROM users WHERE role IN ('super_admin','manager')
     ORDER BY created_at DESC NULLS LAST`
  );
  res.json({ success: true, managers: result.rows });
});

router.post("/managers", auth, onlySuperAdmin, async (req, res) => {
  try {
    const firstName = String(req.body?.first_name || "").trim();
    const lastName = String(req.body?.last_name || "").trim();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!firstName || !lastName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12) {
      return res.status(400).json({ success: false, message: "نام، ایمیل معتبر و رمز حداقل ۱۲ کاراکتری لازم است." });
    }
    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      `INSERT INTO users (first_name, last_name, email, password_hash, email_verified, role, status)
       VALUES ($1,$2,$3,$4,TRUE,'manager','active')
       RETURNING id, first_name, last_name, email, role, status`,
      [firstName, lastName, email, hash]
    );
    await logActivity(req.adminUser.id, "manager_created", { managerId: result.rows[0].id, email });
    res.status(201).json({ success: true, manager: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ success: false, message: "این ایمیل قبلاً ثبت شده است." });
    console.error("Create manager:", error.message);
    res.status(500).json({ success: false, message: "ساخت مدیر انجام نشد." });
  }
});

router.patch("/managers/:id/status", auth, onlySuperAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;
    if (!Number.isSafeInteger(id) || id < 1 || !["active", "blocked"].includes(status)) {
      return res.status(400).json({ success: false, message: "درخواست نامعتبر است." });
    }
    if (id === Number(req.adminUser.id)) return res.status(400).json({ success: false, message: "وضعیت حساب خودتان را از اینجا تغییر ندهید." });
    const result = await pool.query(
      `UPDATE users SET status = $1, updated_at = NOW()
       WHERE id = $2 AND role = 'manager'
       RETURNING id, email, status`,
      [status, id]
    );
    if (!result.rows.length) return res.status(404).json({ success: false, message: "مدیر پیدا نشد." });
    await logActivity(req.adminUser.id, "manager_status_changed", { managerId: id, status });
    res.json({ success: true, manager: result.rows[0] });
  } catch (error) {
    console.error("Manager status:", error.message);
    res.status(500).json({ success: false, message: "وضعیت مدیر تغییر نکرد." });
  }
});

module.exports = router;
