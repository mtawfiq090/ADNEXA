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

    const token = header.slice(7);

    req.user = jwt.verify(token, process.env.JWT_SECRET);

    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired token"
    });
  }
}

// RPC REQUEST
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
    throw new Error("Ethereum RPC request failed");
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

  return BigInt(whole) * 10n ** BigInt(DECIMALS) +
    BigInt((fraction + "000000").slice(0, DECIMALS));
}

// CREATE PAYMENT ORDER
router.post("/orders", authenticate, async (req, res) => {
  const client = await pool.connect();

  let transactionStarted = false;

  try {
    const userId = req.user.id;
    const planId = Number(req.body.plan_id);

    const listingId =
      req.body.listing_id === undefined ||
      req.body.listing_id === null ||
      req.body.listing_id === ""
        ? null
        : Number(req.body.listing_id);

    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid plan"
      });
    }

    if (
      listingId !== null &&
      (!Number.isInteger(listingId) || listingId <= 0)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid listing"
      });
    }

    const receiver = process.env.USDT_RECEIVER_ADDRESS || "";

    if (!/^0x[a-fA-F0-9]{40}$/.test(receiver)) {
      return res.status(503).json({
        success: false,
        message: "Payment wallet is not configured"
      });
    }

    await client.query("BEGIN");
    transactionStarted = true;

    const planResult = await client.query(
      `SELECT id, name, price_usd, duration_days, plan_type
       FROM ad_plans
       WHERE id=$1 AND is_active=TRUE`,
      [planId]
    );

    if (!planResult.rows.length) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(404).json({
        success: false,
        message: "Plan not found"
      });
    }

    const plan = planResult.rows[0];

    if (Number(plan.price_usd) <= 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).json({
        success: false,
        message: "Free plan does not require USDT payment"
      });
    }

    if (listingId !== null) {
      const listing = await client.query(
        `SELECT id
         FROM listings
         WHERE id=$1 AND user_id=$2`,
        [listingId, userId]
      );

      if (!listing.rows.length) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(403).json({
          success: false,
          message: "Listing not found or not owned by user"
        });
      }
    }

    // PREVENT DUPLICATE ORDERS
    const lockKey =
      `${userId}:${plan.id}:${listingId ?? "null"}`;

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      [lockKey]
    );

    const existingResult = await client.query(
      `SELECT
         o.id,
         o.amount_usd,
         o.status,
         p.id AS payment_id
       FROM orders o
       LEFT JOIN LATERAL (
         SELECT id, status
         FROM payments
         WHERE order_id = o.id
         ORDER BY id DESC
         LIMIT 1
       ) p ON TRUE
       WHERE o.user_id = $1
         AND o.plan_id = $2
         AND o.listing_id IS NOT DISTINCT FROM $3
         AND o.status = 'pending'
         AND (p.status = 'pending' OR p.id IS NULL)
       ORDER BY o.id DESC
       LIMIT 1
       FOR UPDATE OF o`,
      [userId, plan.id, listingId]
    );

    let order;
    let reused = false;

    if (existingResult.rows.length > 0) {
      order = existingResult.rows[0];
      reused = true;

      if (!order.payment_id) {
        await client.query(
          `INSERT INTO payments
           (order_id, network, currency, amount,
            wallet_address, status)
           VALUES ($1, 'Ethereum ERC20', 'USDT', $2, $3, 'pending')`,
          [order.id, order.amount_usd, receiver]
        );
      }
    } else {
      const orderResult = await client.query(
        `INSERT INTO orders
         (user_id, plan_id, listing_id, amount_usd, status)
         VALUES ($1, $2, $3, $4, 'pending')
         RETURNING id, amount_usd, status`,
        [userId, plan.id, listingId, plan.price_usd]
      );

      order = orderResult.rows[0];

      await client.query(
        `INSERT INTO payments
         (order_id, network, currency, amount,
          wallet_address, status)
         VALUES ($1, 'Ethereum ERC20', 'USDT', $2, $3, 'pending')`,
        [order.id, plan.price_usd, receiver]
      );
    }

    await client.query("COMMIT");
    transactionStarted = false;

    return res.status(reused ? 200 : 201).json({
      success: true,
      message: reused
        ? "Existing pending order returned"
        : "Payment order created",
      order: {
        id: order.id,
        plan: plan.name,
        amount: order.amount_usd,
        currency: "USDT",
        network: "Ethereum ERC20",
        wallet_address: receiver,
        status: "pending"
      }
    });

  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Create payment order:", error.message);

    return res.status(500).json({
      success: false,
      message: "Could not create payment order"
    });

  } finally {
    client.release();
  }
});

// VERIFY USDT PAYMENT
router.post("/verify", authenticate, async (req, res) => {
  const client = await pool.connect();

  let transactionStarted = false;

  try {
    const userId = req.user.id;
    const orderId = Number(req.body.order_id);
    const txHash = String(
      req.body.transaction_hash || ""
    ).trim();

    if (
      !Number.isInteger(orderId) ||
      orderId <= 0 ||
      !/^0x[a-fA-F0-9]{64}$/.test(txHash)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID or transaction hash"
      });
    }

    const chainId = await rpc("eth_chainId");

    if (BigInt(chainId) !== 1n) {
      throw new Error("Wrong Ethereum network");
    }

    const receiver = process.env.USDT_RECEIVER_ADDRESS || "";

    if (!/^0x[a-fA-F0-9]{40}$/.test(receiver)) {
      throw new Error("Invalid receiver wallet");
    }

    const receipt = await rpc(
      "eth_getTransactionReceipt",
      [txHash]
    );

    if (!receipt) {
      return res.status(202).json({
        success: false,
        message: "Transaction not found or not mined yet"
      });
    }

    if (
      receipt.transactionHash.toLowerCase() !== txHash.toLowerCase()
    ) {
      return res.status(400).json({
        success: false,
        message: "Transaction hash mismatch"
      });
    }

    if (receipt.status !== "0x1") {
      return res.status(400).json({
        success: false,
        message: "Transaction failed"
      });
    }

    const blockNumber = BigInt(receipt.blockNumber);

    const currentBlock = BigInt(
      await rpc("eth_blockNumber")
    );

    if (currentBlock < blockNumber) {
      throw new Error("Invalid blockchain block");
    }

    const confirmations =
      currentBlock - blockNumber + 1n;

    if (confirmations < BigInt(REQUIRED_CONFIRMATIONS)) {
      return res.status(202).json({
        success: false,
        message: "Waiting for confirmations",
        confirmations: Number(confirmations),
        required: REQUIRED_CONFIRMATIONS
      });
    }

    await client.query("BEGIN");
    transactionStarted = true;

    const paymentResult = await client.query(
      `SELECT
         p.id AS payment_id,
         p.amount,
         p.status AS payment_status,
         o.id AS order_id,
         o.amount_usd,
         o.status AS order_status
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.id=$1 AND o.user_id=$2
       FOR UPDATE OF p, o`,
      [orderId, userId]
    );

    if (!paymentResult.rows.length) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(404).json({
        success: false,
        message: "Payment order not found"
      });
    }

    const payment = paymentResult.rows[0];

    if (
      payment.payment_status === "confirmed" &&
      payment.order_status === "paid"
    ) {
      await client.query("COMMIT");
      transactionStarted = false;

      return res.json({
        success: true,
        message: "Payment already confirmed",
        order_id: orderId,
        status: "paid"
      });
    }

    if (
      payment.payment_status !== "pending" ||
      payment.order_status !== "pending"
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).json({
        success: false,
        message: "Order is not payable"
      });
    }

    const expectedReceiver =
      "0x" +
      receiver.slice(2).toLowerCase().padStart(64, "0");

    const expectedAmount = toUsdtUnits(payment.amount_usd);

    let validTransfer = false;

    for (const log of receipt.logs || []) {
      if (
        String(log.address).toLowerCase() !==
        USDT_CONTRACT.toLowerCase()
      ) {
        continue;
      }

      if (
        !log.topics ||
        log.topics.length < 3 ||
        log.topics[0].toLowerCase() !== TRANSFER_TOPIC
      ) {
        continue;
      }

      if (
        log.topics[2].toLowerCase() !==
        expectedReceiver.toLowerCase()
      ) {
        continue;
      }

      const transferredAmount = BigInt(log.data);

      if (transferredAmount === expectedAmount) {
        validTransfer = true;
        break;
      }
    }

    if (!validTransfer) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).json({
        success: false,
        message: "USDT transfer does not match this order"
      });
    }

    const existing = await client.query(
      `SELECT id
       FROM payments
       WHERE transaction_hash=$1
       LIMIT 1`,
      [txHash]
    );

    if (existing.rows.length) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(409).json({
        success: false,
        message: "Transaction hash already used"
      });
    }

    await client.query(
      `UPDATE payments
       SET transaction_hash=$1,
           status='confirmed',
           confirmed_at=NOW()
       WHERE id=$2`,
      [txHash, payment.payment_id]
    );

    await client.query(
      `UPDATE orders
       SET status='paid'
       WHERE id=$1`,
      [orderId]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return res.json({
      success: true,
      message: "USDT payment confirmed",
      order_id: orderId,
      confirmations: Number(confirmations),
      status: "paid"
    });

  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Payment verification:", error.message);

    return res.status(500).json({
      success: false,
      message: "Payment verification failed"
    });

  } finally {
    client.release();
  }
});

module.exports = router;
