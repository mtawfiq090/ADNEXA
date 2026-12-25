"use strict";

const express = require("express");
const crypto = require("crypto");
const pool = require("../db");

const router = express.Router();

const EMAIL_API_KEY = process.env.EMAIL_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM;

// CREATE VERIFICATION TOKEN
function createVerificationToken() {
  return crypto.randomBytes(32).toString("hex");
}

// SEND VERIFICATION EMAIL
async function sendVerificationEmail(email, token) {
  if (!EMAIL_API_KEY || !EMAIL_FROM) {
    throw new Error("Email service is not configured");
  }

  const verificationUrl =
    `${process.env.APP_URL}/api/email/verify?token=${token}`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${EMAIL_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: [email],
      subject: "Verify your ADNEXA account",
      html: `
        <h2>Welcome to ADNEXA</h2>
        <p>Click the button below to verify your email.</p>
        <a href="${verificationUrl}"
           style="padding:12px 20px;background:#49318b;color:white;text-decoration:none;">
           Verify Email
        </a>
        <p>This link expires in 30 minutes.</p>
      `
    })
  });

  if (!response.ok) {
    throw new Error("Email delivery failed");
  }
}

// RESEND VERIFICATION
router.post("/send-verification", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Email is required."
      });
    }

    const result = await pool.query(
      "SELECT id, email, email_verified FROM users WHERE email = $1",
      [String(email).trim().toLowerCase()]
    );

    if (!result.rows.length || result.rows[0].email_verified) {
      return res.json({
        success: true,
        message: "If verification is needed, an email will be sent."
      });
    }

    const user = result.rows[0];
    const token = createVerificationToken();
    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    await pool.query(
      `INSERT INTO email_verifications
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
      [user.id, tokenHash]
    );

    await sendVerificationEmail(user.email, token);

    res.json({
      success: true,
      message: "Verification email sent."
    });

  } catch (error) {
    console.error("Email error:", error.message);

    res.status(500).json({
      success: false,
      message: "Unable to send verification email."
    });
  }
});

// VERIFY EMAIL
router.get("/verify", async (req, res) => {
  try {
    const { token } = req.query;

    if (!token || typeof token !== "string") {
      return res.status(400).send("Invalid verification link.");
    }

    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const result = await pool.query(
      `SELECT id, user_id
       FROM email_verifications
       WHERE token_hash = $1
       AND expires_at > NOW()
       AND used_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [tokenHash]
    );

    if (!result.rows.length) {
      return res.status(400).send("Verification link expired or invalid.");
    }

    const verification = result.rows[0];

    await pool.query("BEGIN");

    try {
      await pool.query(
        "UPDATE users SET email_verified = TRUE WHERE id = $1",
        [verification.user_id]
      );

      await pool.query(
        "UPDATE email_verifications SET used_at = NOW() WHERE id = $1",
        [verification.id]
      );

      await pool.query("COMMIT");
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }

    res.send("Your ADNEXA email has been verified successfully.");

  } catch (error) {
    console.error("Verification error:", error.message);

    res.status(500).send("Email verification failed.");
  }
});

module.exports = router;
