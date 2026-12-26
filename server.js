"use strict";

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const path = require("path");

const authRoutes = require("./routes/auth");
const emailRoutes = require("./routes/email");
const listingRoutes = require("./routes/listings");
const app = express();
const PORT = process.env.PORT || 3000;

app.disable("x-powered-by");

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "2mb" }));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error("Origin not allowed"));
  }
}));

// WEBSITE
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// AUTHENTICATION
app.use("/api/auth", authRoutes);
app.use("/api/email", emailRoutes);
app.use("/api/listings", listingRoutes);
// SERVER STATUS
app.get("/api/status", async (req, res) => {
  try {
    const pool = require("./db");
    await pool.query("SELECT 1");

    res.json({
      success: true,
      application: "ADNEXA",
      server: "online",
      database: "connected"
    });
  } catch (error) {
    res.status(503).json({
      success: false,
      application: "ADNEXA",
      server: "online",
      database: "disconnected"
    });
  }
});

// API NOT FOUND
app.use("/api", (req, res) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found"
  });
});

// ERROR HANDLER
app.use((err, req, res, next) => {
  console.error("Server error:", err.message);

  res.status(500).json({
    success: false,
    message: "Internal server error"
  });
});

app.listen(PORT, () => {
  console.log(`ADNEXA running on port ${PORT}`);
});

module.exports = app;
