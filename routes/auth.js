"use strict";

const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const pool = require("../db");

const router = express.Router();

function createToken(user) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET is missing or too short");
  }

  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
}

async function sendVerificationEmail(email, firstName) {
  const apiKey = process.env.EMAIL_API_KEY;
  const from = process.env.EMAIL_FROM;
  const appUrl = process.env.APP_URL;

  if (!apiKey || !from || !appUrl) {
    throw new Error("Email configuration is incomplete");
  }

  const token = crypto.randomBytes(32).toString("hex");

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  await pool.query(
    `INSERT INTO email_verifications
     (user_id, token_hash, expires_at)
     SELECT id, $2, NOW() + INTERVAL '30 minutes'
     FROM users
     WHERE email = $1`,
    [email, tokenHash]
  );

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
          <p>Hello ${String(firstName).replace(/[&<>"']/g, "")},</p>
          <p>Thank you for registering.</p>
          <p>Please click the button below to verify your email address.</p>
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
    throw new Error("Resend email delivery failed");
  }
}

// REGISTER
router.post("/register", async (req, res) => {
  try {
    const { first_name, last_name, email, password } = req.body || {};

    if (!first_name || !last_name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "All fields are required."
      });
    }

    if (
      typeof first_name !== "string" ||
      typeof last_name !== "string" ||
      typeof email !== "string" ||
      typeof password !== "string"
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid input."
      });
    }

    const firstName = first_name.trim();
    const lastName = last_name.trim();
    const normalizedEmail = email.trim().toLowerCase();

    if (!firstName || !lastName || firstName.length > 100 ||
        lastName.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Invalid name."
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
        normalizedEmail.length > 255) {
      return res.status(400).json({
        success: false,
        message: "Invalid email address."
      });
    }

    if (password.length < 10 || password.length > 128) {
      return res.status(400).json({
        success: false,
        message: "Password must contain 10 to 128 characters."
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const result = await pool.query(
      `INSERT INTO users
       (first_name, last_name, email, password_hash)
       VALUES ($1
