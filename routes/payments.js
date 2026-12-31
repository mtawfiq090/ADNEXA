"use strict";

const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../db");

const router = express.Router();

const USDT_CONTRACT =
  "0xdAC17F958D2ee523a2206206994597C13D831ec7";

const RECEIVING_WALLET =
  "0xBFc2E84e5E91576E404305af7Ea713f8E19A2d63";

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
    BigInt(whole) * 10n ** BigInt(DECIMALS) +
    BigInt((fraction + "000000").slice(0, 6))
  );
}

// PLAN FEATURES
function getPlanFeatures(plan) {
  if (plan.plan_type === "featured") {
    return FEATURED_FEATURES;
  }

  if (
    plan.plan_type === "gold" ||
    String(plan.name).trim() === "طلایی"
  ) {
    return GOLD_FEATURES;
  }

  return PREMIUM_FEATURES;
}

// ADDRESS NORMALIZATION
function normalizeAddress(address) {
  return String(address || "").toLowerCase();
}

// GET PLANS
router.get("/plans", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, description, price_usd,
              duration_days, plan_type
       FROM ad_plans
       WHERE is_active = TRUE
       ORDER BY id ASC`
    );

    return res.json({
      success: true,
      plans: result.rows
    });
  } catch (error) {
    console.error("GET PLANS ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load plans"
    });
  }
});

// CREATE ORDER
router.post("/orders", authenticate, async (req, res) => {
  const client = await pool.connect();

  try {
    const userId = req.user.id;
    const planId = Number(req.body.plan_id);
    const listingId = req.body.listing_id
      ? Number(req.body.listing_id)
      : null;

    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid plan"
      });
    }

    await client.query("BEGIN");

    const planResult = await client.query(
      `SELECT *
       FROM ad_plans
       WHERE id = $1 AND is_active = TRUE
       FOR UPDATE`,
      [planId]
    );

    if (planResult.rowCount === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        success: false,
        message: "Plan not found or inactive"
      });
    }

    const plan = planResult.rows[0];
    const amount = Number(plan.price_usd);

    if (!Number.isFinite(amount) || amount <= 0) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        success: false,
        message: "This plan does not require payment"
      });
    }

    if (plan.plan_type === "featured") {
      if (!listingId || !Number.isInteger(listingId)) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          success: false,
          message: "A listing is required for featured plan"
        });
      }

      const listingResult = await client.query(
        `SELECT id
         FROM listings
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [listingId, userId]
      );

      if (listingResult.rowCount === 0) {
        await client.query("ROLLBACK");

        return res.status(403).json({
          success: false,
          message: "Listing not found or not owned by user"
        });
      }
    } else if (listingId !== null) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        success: false,
        message: "This plan is for the account, not a listing"
      });
    }

    await client.query(
  "SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))",
  [userId, planId]
);

    const existing = await client.query(
      `SELECT o.id
       FROM orders o
       JOIN payments p ON p.order_id = o.id
       WHERE o.user_id = $1
         AND o.plan_id = $2
         AND o.status = 'pending'
         AND p.status = 'pending'
         AND (
           (o.listing_id IS NULL AND $3::bigint IS NULL)
           OR o.listing_id = $3
         )
       ORDER BY o.id DESC
       LIMIT 1`,
      [userId, planId, listingId]
    );

    if (existing.rowCount > 0) {
      const orderId = existing.rows[0].id;

      await client.query("COMMIT");

      return res.json({
        success: true,
        message: "Existing pending order",
        order_id: orderId,
        amount_usd: amount,
        currency: "USDT",
        network: "Ethereum ERC20",
        wallet_address: RECEIVING_WALLET
      });
    }

    const orderResult = await client.query(
      `INSERT INTO orders
       (user_id, plan_id, listing_id, amount_usd, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING id`,
      [userId, planId, listingId, amount]
    );

    const orderId = orderResult.rows[0].id;

    await client.query(
      `INSERT INTO payments
       (order_id, network, currency, amount,
        wallet_address, status)
       VALUES ($1, 'Ethereum ERC20', 'USDT',
               $2, $3, 'pending')`,
      [orderId, amount, RECEIVING_WALLET]
    );

    await client.query("COMMIT");

    return res.status(201).json({
      success: true,
      message: "Order created",
      order_id: orderId,
      amount_usd: amount,
      currency: "USDT",
      network: "Ethereum ERC20",
      wallet_address: RECEIVING_WALLET
    });

  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});

    console.error("CREATE ORDER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Could not create order"
    });

  } finally {
    client.release();
  }
});

// VERIFY PAYMENT
router.post("/verify", authenticate, async (req, res) => {
  const client = await pool.connect();

  let transactionStarted = false;

  try {
    const userId = req.user.id;

    const orderId = Number(req.body.order_id);

    const txHash = String(
      req.body.transaction_hash || ""
    ).trim().toLowerCase();

    if (
      !Number.isInteger(orderId) ||
      orderId <= 0 ||
      !/^0x[a-f0-9]{64}$/.test(txHash)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid order or transaction hash"
      });
    }

    // CHECK NETWORK
    const chainId = await rpc("eth_chainId");

    if (BigInt(chainId) !== 1n) {
      return res.status(400).json({
        success: false,
        message: "Ethereum mainnet required"
      });
    }

    // CHECK TRANSACTION RECEIPT
    const receipt = await rpc(
      "eth_getTransactionReceipt",
      [txHash]
    );

    if (!receipt) {
      return res.status(400).json({
        success: false,
        message: "Transaction not found or not confirmed"
      });
    }

    if (receipt.status !== "0x1") {
      return res.status(400).json({
        success: false,
        message: "Transaction failed"
      });
    }

    const currentBlock = BigInt(
      await rpc("eth_blockNumber")
    );

    const transactionBlock = BigInt(
      receipt.blockNumber
    );

    const confirmations =
      currentBlock - transactionBlock + 1n;

    if (confirmations < BigInt(REQUIRED_CONFIRMATIONS)) {
      return res.status(400).json({
        success: false,
        message: "Not enough confirmations",
        confirmations: confirmations.toString(),
        required: REQUIRED_CONFIRMATIONS
      });
    }

    // CHECK PAYMENT LOGS
    const receiverTopic =
      "0x" +
      RECEIVING_WALLET
        .slice(2)
        .toLowerCase()
        .padStart(64, "0");

    const matchingLogs = (receipt.logs || []).filter(log => {
      return (
        normalizeAddress(log.address) ===
          normalizeAddress(USDT_CONTRACT) &&
        log.topics &&
        log.topics.length === 3 &&
        log.topics[0].toLowerCase() === TRANSFER_TOPIC &&
        log.topics[2].toLowerCase() === receiverTopic
      );
    });

    if (matchingLogs.length !== 1) {
      return res.status(400).json({
        success: false,
        message: "USDT transfer could not be verified"
      });
    }

    const receivedAmount = BigInt(
      matchingLogs[0].data
    );

    await client.query("BEGIN");
    transactionStarted = true;

    // LOCK ORDER AND PAYMENT
    const orderResult = await client.query(
      `SELECT
         o.id AS order_id,
         o.user_id,
         o.plan_id,
         o.listing_id,
         o.amount_usd,
         o.status AS order_status,
         p.id AS payment_id,
         p.amount AS payment_amount,
         p.wallet_address,
         p.status AS payment_status,
         ap.name AS plan_name,
         ap.plan_type,
         ap.duration_days,
         ap.price_usd
       FROM orders o
       JOIN payments p ON p.order_id = o.id
       JOIN ad_plans ap ON ap.id = o.plan_id
       WHERE o.id = $1
         AND o.user_id = $2
       FOR UPDATE OF o, p`,
      [orderId, userId]
    );

    if (orderResult.rowCount === 0) {
      throw new Error("Order or payment not found");
    }

    const order = orderResult.rows[0];

    // ALREADY PAID
    if (
      order.order_status === "paid" &&
      order.payment_status === "confirmed"
    ) {
      const subscription = await client.query(
        `SELECT id, expires_at, status
         FROM user_subscriptions
         WHERE order_id = $1`,
        [orderId]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      if (subscription.rowCount === 0) {
        return res.status(409).json({
          success: false,
          message: "Payment requires manual review"
        });
      }

      return res.json({
        success: true,
        message: "Payment already confirmed",
        subscription: subscription.rows[0]
      });
    }

    if (
      order.order_status !== "pending" ||
      order.payment_status !== "pending"
    ) {
      throw new Error("Order is not pending");
    }

    if (
      normalizeAddress(order.wallet_address) !==
      normalizeAddress(RECEIVING_WALLET)
    ) {
      throw new Error("Receiving wallet mismatch");
    }

    // CHECK AMOUNT
    const expectedAmount = toUsdtUnits(
      order.price_usd
    );

    if (
      receivedAmount !== expectedAmount ||
      toUsdtUnits(order.amount_usd) !== expectedAmount ||
      toUsdtUnits(order.payment_amount) !== expectedAmount
    ) {
      throw new Error("Payment amount mismatch");
    }

    // CHECK DUPLICATE TRANSACTION
    const duplicate = await client.query(
      `SELECT id
       FROM payments
       WHERE transaction_hash = $1
       LIMIT 1`,
      [txHash]
    );

    if (duplicate.rowCount > 0) {
      throw new Error("Transaction already used");
    }

    // CHECK FEATURED LISTING
    if (order.plan_type === "featured") {
      if (!order.listing_id) {
        throw new Error("Featured plan requires a listing");
      }

      const listing = await client.query(
        `SELECT id
         FROM listings
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [order.listing_id, userId]
      );

      if (listing.rowCount === 0) {
        throw new Error("Listing not found");
      }
    } else if (order.listing_id !== null) {
      throw new Error("Invalid account plan listing");
    }

    // CALCULATE SUBSCRIPTION PERIOD
    let startsAt = new Date();
    let expiresAt;

    if (order.plan_type === "featured") {
      const previous = await client.query(
        `SELECT MAX(expires_at) AS latest_expiry
         FROM listings
         WHERE id = $1
           AND expires_at > NOW()`,
        [order.listing_id]
      );

      if (previous.rows[0].latest_expiry) {
        const oldExpiry = new Date(
          previous.rows[0].latest_expiry
        );

        if (oldExpiry > startsAt) {
          startsAt = oldExpiry;
        }
      }
    } else {
      const previous = await client.query(
        `SELECT MAX(expires_at) AS latest_expiry
         FROM user_subscriptions
         WHERE user_id = $1
           AND status = 'active'
           AND expires_at > NOW()
           AND plan_type IN ('premium', 'gold')`,
        [userId]
      );

      if (previous.rows[0].latest_expiry) {
        const oldExpiry = new Date(
          previous.rows[0].latest_expiry
        );

        if (oldExpiry > startsAt) {
          startsAt = oldExpiry;
        }
      }
    }

    expiresAt = new Date(startsAt);

    expiresAt.setUTCDate(
      expiresAt.getUTCDate() +
      Number(order.duration_days)
    );

    if (
      !Number.isInteger(Number(order.duration_days)) ||
      Number(order.duration_days) <= 0
    ) {
      throw new Error("Invalid plan duration");
    }

    const plan = {
      name: order.plan_name,
      plan_type: order.plan_type
    };

    const features = getPlanFeatures(plan);

    // CONFIRM PAYMENT
    await client.query(
      `UPDATE payments
       SET transaction_hash = $1,
           status = 'confirmed',
           confirmed_at = NOW(),
           block_number = $2,
           confirmations = $3
       WHERE id = $4`,
      [
        txHash,
        transactionBlock.toString(),
        Number(confirmations),
        order.payment_id
      ]
    );

    // MARK ORDER PAID
    await client.query(
      `UPDATE orders
       SET status = 'paid'
       WHERE id = $1`,
      [orderId]
    );

    // CREATE SUBSCRIPTION
    await client.query(
      `INSERT INTO user_subscriptions
       (user_id, listing_id, plan_id, order_id,
        starts_at, expires_at, status,
        plan_type, features)
       VALUES ($1, $2, $3, $4, $5, $6,
               'active', $7, $8::jsonb)`,
      [
        userId,
        order.listing_id,
        order.plan_id,
        orderId,
        startsAt,
        expiresAt,
        order.plan_type,
        JSON.stringify(features)
      ]
    );

    // ACTIVATE FEATURED LISTING
    if (order.plan_type === "featured") {
      await client.query(
        `UPDATE listings
         SET is_featured = TRUE,
             expires_at = $1,
             updated_at = NOW()
         WHERE id = $2
           AND user_id = $3`,
        [expiresAt, order.listing_id, userId]
      );
    }

    await client.query("COMMIT");
    transactionStarted = false;

    return res.json({
      success: true,
      message: "Payment verified successfully",
      order_id: orderId,
      transaction_hash: txHash,
      amount_usdt: order.price_usd,
      confirmations: confirmations.toString(),
      plan: order.plan_name,
      starts_at: startsAt,
      expires_at: expiresAt,
      features
    });

  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("VERIFY PAYMENT ERROR:", error);

    return res.status(400).json({
      success: false,
      message: error.message || "Payment verification failed"
    });

  } finally {
    client.release();
  }
});
// ETHEREUM RPC HEALTH CHECK
router.get("/rpc-status", async (req, res) => {
  try {
    const chainId = await rpc("eth_chainId");
    const blockNumber = await rpc("eth_blockNumber");

    if (BigInt(chainId) !== 1n) {
      return res.status(503).json({
        success: false,
        message: "Wrong Ethereum network"
      });
    }

    return res.json({
      success: true,
      network: "Ethereum Mainnet",
      chain_id: Number(BigInt(chainId)),
      latest_block: Number(BigInt(blockNumber)),
      rpc_status: "connected"
    });

  } catch (error) {
    console.error("RPC STATUS ERROR:", error);

    return res.status(503).json({
      success: false,
      rpc_status: "disconnected",
      message: "Ethereum RPC connection failed"
    });
  }
});
// USER PAYMENT HISTORY
router.get("/history", authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         o.id AS order_id,
         o.amount_usd,
         o.status AS order_status,
         o.created_at,
         ap.name AS plan_name,
         p.currency,
         p.network,
         p.transaction_hash,
         p.status AS payment_status,
         p.confirmed_at
       FROM orders o
       JOIN ad_plans ap ON ap.id = o.plan_id
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.user_id = $1
       ORDER BY o.id DESC`,
      [req.user.id]
    );

    return res.json({
      success: true,
      payments: result.rows
    });

  } catch (error) {
    console.error("PAYMENT HISTORY ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load payment history"
    });
  }
});

module.exports = router;
