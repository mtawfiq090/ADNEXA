"use strict";

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { Pool } = require("pg");

const app = express();

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;

app.disable("x-powered-by");

app.use(helmet());

app.use(express.json({ limit: "2mb" }));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.length === 0 ||
        allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error("Origin not allowed"));
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

// DATABASE CONNECTION

const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: process.env.NODE_ENV === "production"
        ? { rejectUnauthorized: false }
        : false
    })
  : null;

// HEALTH CHECK

app.get("/", (req, res) => {
  res.json({
    success: true,
    name: "ADNEXA",
    message: "Advertising Without Borders",
    status: "running"
  });
});

// API STATUS

app.get("/api/status", async (req, res) => {
  let database = "not_configured";

  if (pool) {
    try {
      await pool.query("SELECT 1");
      database = "connected";
    } catch (error) {
      database = "disconnected";
    }
  }

  res.json({
    success: true,
    application: "ADNEXA",
    server: "online",
    database
  });
});

// 404 HANDLER

app.use("/api", (req, res) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found"
  });
});

// GENERAL ERROR HANDLER

app.use((err, req, res, next) => {
  console.error("Server error:", err.message);

  res.status(500).json({
    success: false,
    message: "Internal server error"
  });
});

// START SERVER

app.listen(PORT, () => {
  console.log(`ADNEXA server running on port ${PORT}`);
});

// GRACEFUL DATABASE SHUTDOWN

process.on("SIGTERM", async () => {
  if (pool) {
    await pool.end();
  }

  process.exit(0);
});

module.exports = { app, pool };
