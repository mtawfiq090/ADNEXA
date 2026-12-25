"use strict";

const express = require("express");
const crypto = require("crypto");
const pool = require("../db");

const router = express.Router();

function createToken() {
  return crypto.randomBytes(32).toString("hex");
}

function hashToken(token) {
  return crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");
}

async function sendEmail(email, token) {
  const apiKey = process.env.EMAIL_API_KEY;
  const from = process.env.EMAIL_FROM;
  const appUrl = process.env.APP_URL;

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
      from,
      to: [email],
      subject: "Verify your ADNEXA account",
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:25px;">
          <h2>Welcome to ADNEXA</h2>
          <p>Thank you for registering.</p>
          <p>Click below to verify your email address:</p>
          <a href="${verificationUrl}"
             style="display:inline-block;padding:12px 22px;background:#49318b;color:white;text-decoration:none;border-radius:6px;">
            Verify Email
          </a>
          <p>This link expires in 30 minutes.</p>
          <p>ADNEXA - Advertising Without Borders</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    throw new Error("Email delivery failed");
  }
}

async function createVerification(user) {
  const token = createToken();
  const tokenHash = hashToken(token);

  await pool.query(
    `INSERT INTO email_verifications
     (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
    [user.id, tokenHash]
  );

  await sendEmail(user.email, token);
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
  const client = await pool.connect();

  try {
    const { token } = req.query;

    if (typeof token !== "string" || !token) {
      return res.status(400).send("Invalid verification link.");
    }

    const tokenHash = hashToken(token);

    await client.query("BEGIN");

    const result = await client.query(
      `SELECT id, user_id
       FROM email_verifications
       WHERE token_hash = $1
         AND
