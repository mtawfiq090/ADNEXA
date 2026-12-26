"use strict";

const express = require("express");
const crypto = require("crypto");
const pool = require("../db");

const router = express.Router();

// CREATE VERIFICATION TOKEN
function createVerificationToken() {
  return crypto.randomBytes(32).toString("hex");
}

// HASH TOKEN
function hashToken(token) {
  return crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");
}

// SEND EMAIL THROUGH RESEND
async function sendVerificationEmail(email, token) {
const apiKey = process.env.RESEND_API_KEY || process.env.EMAIL_API_KEY;
const from = process.env.RESEND_FROM || process.env.EMAIL_FROM;
const appUrl = process.env.APP_URL || "https://adnexa.onrender.com";;

  if (!apiKey || !from || !appUrl) {
    throw new Error("Email configuration is incomplete");
  }

  const verificationUrl =
    `${appUrl.replace(/\/$/, "")}/api/email/verify?token=${token}`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: from,
      to: [email],
      subject: "Verify your ADNEXA account",
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:25px;">
          <h2>Welcome to ADNEXA</h2>

          <p>Thank you for registering.</p>

          <p>Please verify your email address by clicking the button below.</p>

          <a href="${verificationUrl}"
             style="display:inline-block;padding:13px 22px;background:#49318b;color:white;text-decoration:none;border-radius:6px;">
             Verify Email
          </a>

          <p>This link expires in 30 minutes.</p>

          <p>If you did not create this account, ignore this email.</p>

          <p>ADNEXA - Advertising Without Borders</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error("Resend error:", errorText);
    throw new Error("Email delivery failed");
  }
}

// CREATE AND SEND VERIFICATION
async function createVerification(user) {
  const token = createVerificationToken();
  const tokenHash = hashToken(token);

  await pool.query(
    `INSERT INTO email_verifications
     (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
    [user.id, tokenHash]
  );

  await sendVerificationEmail(user.email, token);
}

// RESEND VERIFICATION EMAIL
router.post("/send-verification", async (req, res) => {
  try {
    const { email } = req.body || {};

    if (typeof email !== "string" || !email.trim()) {
      return res.status(400).json({
        success: false,
        message: "Email is required."
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const result = await pool.query(
      `SELECT id, email, email_verified
       FROM users
       WHERE email = $1`,
      [normalizedEmail]
    );

    if (!result.rows.length || result.rows[0].email_verified) {
      return res.json({
        success: true,
        message: "If verification is needed, an email will be sent."
      });
    }

    await createVerification(result.rows[0]);

    return res.json({
      success: true,
      message: "Verification email sent."
    });

  } catch (error) {
    console.error("Resend verification error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to send verification email."
    });
  }
});

// VERIFY EMAIL
router.get("/verify", async (req, res) => {
  const token = req.query.token;

  if (typeof token !== "string" || !token) {
    return res.status(400).send("Invalid verification link.");
  }

  const tokenHash = hashToken(token);
  const client = await pool.connect();

  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const result = await client.query(
      `SELECT id, user_id
       FROM email_verifications
       WHERE token_hash = $1
         AND expires_at > NOW()
         AND used_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [tokenHash]
    );

    if (!result.rows.length) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).send(
        "Verification link expired or invalid."
      );
    }

    const verification = result.rows[0];

    await client.query(
      `UPDATE users
       SET email_verified = TRUE,
           updated_at = NOW()
       WHERE id = $1`,
      [verification.user_id]
    );

    await client.query(
      `UPDATE email_verifications
       SET used_at = NOW()
       WHERE id = $1`,
      [verification.id]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>ADNEXA Verification</title>
      </head>
      <body style="font-family:Arial;text-align:center;padding:40px;">
        <h2>ADNEXA</h2>
        <h3>Email Verified Successfully!</h3>
        <p>Your account has been verified.</p>
        <p>You can now log in to ADNEXA.</p>
      </body>
      </html>
    `);

  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Email verification error:", error.message);

    return res.status(500).send(
      "Email verification failed."
    );

  } finally {
    client.release();
  }
});

// EXPORT ROUTER
module.exports = router;
