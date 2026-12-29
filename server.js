"use strict";

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const path = require("path");

const authRoutes = require("./routes/auth");
const emailRoutes = require("./routes/email");
const listingRoutes = require("./routes/listings");

const adminRoutes = require("./routes/admin/admin");
const paymentRoutes = require("./routes/payments");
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
app.use("/api/admin", adminRoutes);
app.use("/api/payments", paymentRoutes);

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

// ETHEREUM NETWORK STATUS
app.get("/api/blockchain/status", async (req, res) => {
  try {
    const rpcUrl = process.env.ETH_RPC_URL;

    if (!rpcUrl) {
      return res.status(503).json({
        success: false,
        application: "ADNEXA",
        network: "Ethereum Mainnet",
        message: "ETH_RPC_URL is not configured"
      });
    }

    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "eth_chainId",
        params: [],
        id: 1
      })
    });

    const data = await response.json();

    if (!response.ok || data.error || data.result !== "0x1") {
      throw new Error("Ethereum connection failed");
    }

    res.json({
      success: true,
      application: "ADNEXA",
      network: "Ethereum Mainnet",
      chainId: 1,
      blockchain: "connected"
    });

  } catch (error) {
    console.error("Blockchain error:", error.message);

    res.status(503).json({
      success: false,
      application: "ADNEXA",
      network: "Ethereum Mainnet",
      blockchain: "disconnected"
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

// START SERVER
app.listen(PORT, () => {
  console.log(`ADNEXA running on port ${PORT}`);
});

module.exports = app;
