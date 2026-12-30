"use strict";

const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("../../db");

const router = express.Router();

const SUPER = "superadmin";
const MANAGER = "manager";

let bootstrap;

async function ensureSuperAdmin() {
  const email = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || "");

  if (!email || !password) {
    throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD are required.");
  }

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    password.length < 12 ||
    password.length > 128
  ) {
    throw new Error("Invalid admin email or password.");
  }

  const result = await pool.query(
    "SELECT id, role FROM users WHERE lower(email)=lower($1) LIMIT 1",
    [email]
  );

  if (result.rows.length) {
    const user = result.rows[0];

    if (user.role !== SUPER) {
      throw new Error("ADMIN_EMAIL belongs to a non-superadmin account.");
    }

    // Synchronize the configured admin password.
    const hash = await bcrypt.hash(password, 12);

    await pool.query(
      `UPDATE users
       SET password_hash=$1,
           updated_at=NOW()
       WHERE id=$2 AND role=$3`,
      [hash, user.id, SUPER]
    );

    return;
  }

  const hash = await bcrypt.hash(password, 12);

  await pool.query(
    `INSERT INTO users
     (first_name,last_name,email,password_hash,role,email_verified,status)
     VALUES ($1,$2,$3,$4,$5,TRUE,'active')`,
    [
      process.env.ADMIN_FIRST_NAME || "ADNEXA",
      process.env.ADMIN_LAST_NAME || "Administrator",
      email,
      hash,
      SUPER
    ]
  );
}

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "ورود لازم است."
    });
  }

  try {
    req.adminUser = jwt.verify(token, process.env.JWT_SECRET);

    if (![SUPER, MANAGER].includes(req.adminUser.role)) {
      return res.status(403).json({
        success: false,
        message: "دسترسی مدیر ندارید."
      });
    }

    next();
  } catch {
    return res.status(401).json({
      success: false,
      message: "نشست نامعتبر یا منقضی شده است."
    });
  }
}

function onlySuper(req, res, next) {
  if (req.adminUser.role !== SUPER) {
    return res.status(403).json({
      success: false,
      message: "این بخش فقط برای مدیر اصلی است."
    });
  }

  next();
}

async function logActivity(id, action, details = {}) {
  await pool.query(
    `INSERT INTO admin_logs (admin_id,action,details)
     VALUES ($1,$2,$3::jsonb)`,
    [id, action, JSON.stringify(details)]
  );
}

function fail(label, res, error) {
  console.error(label, error.message);

  return res.status(500).json({
    success: false,
    message: "انجام عملیات ناموفق بود."
  });
}

/* LOGIN */

router.post("/login", async (req, res) => {
  try {
    if (!bootstrap) {
      bootstrap = ensureSuperAdmin().catch(error => {
        bootstrap = null;
        throw error;
      });
    }

    await bootstrap;

    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "ایمیل و رمز عبور الزامی است."
      });
    }

    const q = await pool.query(
      `SELECT id,first_name,last_name,email,password_hash,role,status
       FROM users
       WHERE lower(email)=lower($1)
       AND role IN ($2,$3)
       LIMIT 1`,
      [email, SUPER, MANAGER]
    );

    if (!q.rows.length) {
      return res.status(401).json({
        success: false,
        message: "اطلاعات ورود صحیح نیست."
      });
    }

    const user = q.rows[0];

    if (user.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "حساب مدیر فعال نیست."
      });
    }

    const valid = await bcrypt.compare(password, user.password_hash);

    if (!valid) {
      return res.status(401).json({
        success: false,
        message: "ایمیل یا رمز عبور صحیح نیست."
      });
    }

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
      throw new Error("JWT_SECRET must be at least 32 characters.");
    }

    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
        role: user.role
      },
      process.env.JWT_SECRET,
      { expiresIn: "8h" }
    );

    await logActivity(user.id, "admin_login", {});

    return res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: `${user.first_name || ""} ${user.last_name || ""}`.trim(),
        email: user.email,
        role: user.role
      }
    });
  } catch (error) {
    return fail("Admin login:", res, error);
  }
});

/* CURRENT ADMIN */

router.get("/me", auth, async (req, res) => {
  try {
    const q = await pool.query(
      `SELECT id,first_name,last_name,email,role,status
       FROM users WHERE id=$1`,
      [req.adminUser.id]
    );

    if (!q.rows.length || q.rows[0].status !== "active") {
      return res.status(401).json({
        success: false,
        message: "حساب مدیر فعال نیست."
      });
    }

    const u = q.rows[0];

    return res.json({
      success: true,
      user: {
        id: u.id,
        name: `${u.first_name || ""} ${u.last_name || ""}`.trim(),
        email: u.email,
        role: u.role
      }
    });
  } catch (error) {
    return fail("Admin me:", res, error);
  }
});

/* DASHBOARD */

router.get("/dashboard", auth, async (req, res) => {
  try {
    const [users, listings, pending, admins] = await Promise.all([
      pool.query("SELECT COUNT(*)::int count FROM users WHERE role='user'"),
      pool.query("SELECT COUNT(*)::int count FROM listings"),
      pool.query("SELECT COUNT(*)::int count FROM listings WHERE status='pending'"),
      pool.query("SELECT COUNT(*)::int count FROM users WHERE role IN ('superadmin','manager')")
    ]);

    return res.json({
      success: true,
      stats: {
        users: users.rows[0].count,
        listings: listings.rows[0].count,
        pendingListings: pending.rows[0].count,
        admins: admins.rows[0].count
      }
    });
  } catch (error) {
    return fail("Dashboard:", res, error);
  }
});

/* USERS */

router.get("/users", auth, async (req, res) => {
  try {
    const q = await pool.query(
      `SELECT id,first_name,last_name,email,role,status,email_verified,created_at
       FROM users
       WHERE role='user'
       ORDER BY created_at DESC
       LIMIT 200`
    );

    return res.json({ success: true, users: q.rows });
  } catch (error) {
    return fail("Users:", res, error);
  }
});

router.patch("/users/:id/status", auth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;

    if (!Number.isSafeInteger(id) || id < 1 ||
        !["active", "suspended"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "وضعیت نامعتبر است."
      });
    }

    const q = await pool.query(
      `UPDATE users SET status=$1,updated_at=NOW()
       WHERE id=$2 AND role='user'
       RETURNING id,email,status`,
      [status, id]
    );

    if (!q.rows.length) {
      return res.status(404).json({
        success: false,
        message: "کاربر پیدا نشد."
      });
    }

    await logActivity(req.adminUser.id, "user_status_changed", {
      targetUserId: id,
      status
    });

    return res.json({ success: true, user: q.rows[0] });
  } catch (error) {
    return fail("User status:", res, error);
  }
});

/* LISTINGS */

router.get("/listings", auth, async (req, res) => {
  try {
    const q = await pool.query(
      `SELECT l.id,l.title,l.description,l.status,l.country,l.city,l.created_at,
       u.email AS owner_email
       FROM listings l
       LEFT JOIN users u ON u.id=l.user_id
       ORDER BY l.created_at DESC
       LIMIT 200`
    );

    return res.json({ success: true, listings: q.rows });
  } catch (error) {
    return fail("Listings:", res, error);
  }
});

router.patch("/listings/:id/status", auth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;

    if (!Number.isSafeInteger(id) || id < 1 ||
        !["approved", "rejected", "pending"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "وضعیت آگهی نامعتبر است."
      });
    }

    const q = await pool.query(
      `UPDATE listings SET status=$1
       WHERE id=$2
       RETURNING id,title,status`,
      [status, id]
    );

    if (!q.rows.length) {
      return res.status(404).json({
        success: false,
        message: "آگهی پیدا نشد."
      });
    }

    await logActivity(req.adminUser.id, "listing_status_changed", {
      listingId: id,
      status
    });

    return res.json({ success: true, listing: q.rows[0] });
  } catch (error) {
    return fail("Listing status:", res, error);
  }
});
/* PAYMENTS */

router.get("/payments", auth, onlySuper, async (req, res) => {
  try {
    const q = await pool.query(
      `SELECT
        p.id AS payment_id,
        p.order_id,
        p.network,
        p.currency,
        p.amount,
        p.wallet_address,
        p.transaction_hash,
        p.status AS payment_status,
        p.confirmed_at,
        p.created_at,
        o.user_id,
        o.amount_usd,
        o.status AS order_status,
        u.email AS buyer_email,
        ap.name AS plan_name
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN users u ON u.id = o.user_id
       LEFT JOIN ad_plans ap ON ap.id = o.plan_id
       ORDER BY p.created_at DESC
       LIMIT 200`
    );

    return res.json({
      success: true,
      total: q.rows.length,
      payments: q.rows
    });

  } catch (error) {
    return fail("Admin payments:", res, error);
  }
});

/* ACTIVITY */

router.get("/activity", auth, async (req, res) => {
  try {
    const q = req.adminUser.role === SUPER
      ? await pool.query(
          `SELECT a.id,a.admin_id,a.action,a.details,a.created_at,
           u.email AS admin_email
           FROM admin_logs a
           LEFT JOIN users u ON u.id=a.admin_id
           ORDER BY a.created_at DESC
           LIMIT 300`
        )
      : await pool.query(
          `SELECT id,admin_id,action,details,created_at
           FROM admin_logs
           WHERE admin_id=$1
           ORDER BY created_at DESC
           LIMIT 100`,
          [req.adminUser.id]
        );

    return res.json({ success: true, activities: q.rows });
  } catch (error) {
    return fail("Activity:", res, error);
  }
});

/* MANAGERS */

router.get("/managers", auth, onlySuper, async (req, res) => {
  try {
    const q = await pool.query(
      `SELECT id,first_name,last_name,email,role,status,created_at
       FROM users
       WHERE role IN ($1,$2)
       ORDER BY created_at DESC`,
      [SUPER, MANAGER]
    );

    return res.json({ success: true, managers: q.rows });
  } catch (error) {
    return fail("Managers:", res, error);
  }
});

router.post("/managers", auth, onlySuper, async (req, res) => {
  try {
    const first = String(req.body?.first_name || "").trim();
    const last = String(req.body?.last_name || "").trim();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (!first || !last ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        password.length < 12 || password.length > 128) {
      return res.status(400).json({
        success: false,
        message: "نام، ایمیل معتبر و رمز حداقل ۱۲ کاراکتری لازم است."
      });
    }

    const hash = await bcrypt.hash(password, 12);

    const q = await pool.query(
      `INSERT INTO users
       (first_name,last_name,email,password_hash,email_verified,role,status)
       VALUES ($1,$2,$3,$4,TRUE,$5,'active')
       RETURNING id,first_name,last_name,email,role,status`,
      [first, last, email, hash, MANAGER]
    );

    await logActivity(req.adminUser.id, "manager_created", {
      managerId: q.rows[0].id,
      email
    });

    return res.status(201).json({
      success: true,
      manager: q.rows[0]
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "این ایمیل قبلاً ثبت شده است."
      });
    }

    return fail("Create manager:", res, error);
  }
});

router.patch("/managers/:id/status", auth, onlySuper, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;

    if (!Number.isSafeInteger(id) || id < 1 ||
        !["active", "suspended"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "وضعیت نامعتبر است."
      });
    }

    if (id === Number(req.adminUser.id)) {
      return res.status(400).json({
        success: false,
        message: "وضعیت حساب خودتان را تغییر ندهید."
      });
    }

    const q = await pool.query(
      `UPDATE users SET status=$1,updated_at=NOW()
       WHERE id=$2 AND role=$3
       RETURNING id,email,status`,
      [status, id, MANAGER]
    );

    if (!q.rows.length) {
      return res.status(404).json({
        success: false,
        message: "مدیر پیدا نشد."
      });
    }

    await logActivity(req.adminUser.id, "manager_status_changed", {
      managerId: id,
      status
    });

    return res.json({ success: true, manager: q.rows[0] });
  } catch (error) {
    return fail("Manager status:", res, error);
  }
});

module.exports = router;
