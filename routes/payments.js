"use strict";

const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../db");

const router = express.Router();

const USDT_CONTRACT =
  "0xdAC17F958D2ee523a2206206994597C13D831ec7";

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const DECIMALS = 6;

const REQUIRED_CONFIRMATIONS = Math.max(
  1,
  Number(process.env.USDT_CONFIRMATIONS || 12)
);

const FEATURED_FEATURES = {
  featured: true,
  account_level: "featured"
};

const PREMIUM_FEATURES = {
  featured: false,
  account_level: "premium",
  priority_support: true
};

const GOLD_FEATURES = {
  featured: false,
  account_level: "gold",
  priority_support: true,
  maximum_visibility: true
};

// AUTHENTICATION
function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || "";

    if (!header.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required"
      });
    }

    req.user = jwt.verify(
      header.slice(7),
      process.env.JWT_SECRET
    );

    if (!req.user.id) {
      return res.status(401).json({
        success: false,
        message: "Invalid user token"
      });
    }

    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired token"
    });
  }
}

// ETHEREUM RPC
async function rpc(method, params = []) {
  const url = process.env.ETHEREUM_RPC_URL;

  if (!url) {
    throw new Error("Ethereum RPC is not configured");
  }

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      id: 1
    })
  });

  if (!response.ok) {
    throw new Error("Ethereum RPC request failed");
  }

  const data = await response.json();

  if (data.error || data.result === undefined) {
    throw new Error("Ethereum RPC returned an error");
  }

  return data.result;
}

// USD TO USDT UNITS
function toUsdtUnits(amount) {
  const value = String(amount);

  if (!/^\d+(\.\d{1,6})?$/.test(value)) {
    throw new Error("Invalid payment amount");
  }

  const [whole, fraction = ""] = value.split(".");

  return (
    BigInt(whole) * 10n ** 6n +
    BigInt((fraction + "000000").slice(0, 6))
  );
}

// PLAN FEATURES
function getPlanFeatures(plan) {
  if (plan.plan_type === "featured") {
    return FEATURED
