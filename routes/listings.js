"use strict";

const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../db");

const router = express.Router();

// AUTHENTICATION
function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Please login first."
    });
  }

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired token."
    });
  }
}

// GET APPROVED ADS
router.get("/", async (req, res) => {
  try {
    const { q = "", category = "", country = "" } = req.query;

    const result = await pool.query(
      `SELECT l.id, l.title, l.description,
              l.price_usd, l.price_type,
              l.country, l.city, l.created_at,
              c.name AS category_name
       FROM listings l
       LEFT JOIN categories c ON c.id = l.category_id
       WHERE l.status = 'approved'
       AND ($1 = '' OR l.title ILIKE '%' || $1 || '%'
            OR l.description ILIKE '%' || $1 || '%')
       AND ($2 = '' OR c.slug = $2)
       AND ($3 = '' OR l.country ILIKE '%' || $3 || '%')
       ORDER BY l.created_at DESC
       LIMIT 50`,
      [q, category, country]
    );

    res.json({
      success: true,
      listings: result.rows
    });

  } catch (error) {
    console.error(error.message);
    res.status(500).json({
      success: false,
      message: "Could not load advertisements."
    });
  }
});

// GET USER ADS
router.get("/mine", authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT *
       FROM listings
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json({
      success: true,
      listings: result.rows
    });

  } catch (error) {
    console.error(error.message);
    res.status(500).json({
      success: false,
      message: "Could not load your advertisements."
    });
  }
});

// CREATE AD
router.post("/", authenticate, async (req, res) => {
  try {
    const {
      title,
      description,
      category_id,
      price_usd,
      price_type = "fixed",
      country,
      city
    } = req.body || {};

    if (
      !title || typeof title !== "string" ||
      !description || typeof description !== "string" ||
      !country || typeof country !== "string"
    ) {
      return res.status(400).json({
        success: false,
        message: "Title, description and country are required."
      });
    }

    if (
      title.length > 200 ||
      description.length > 10000 ||
      country.length > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Input is too long."
      });
    }

    if (!["fixed", "negotiable", "free"].includes(price_type)) {
      return res.status(400).json({
        success: false,
        message: "Invalid price type."
      });
    }

    let price = null;

    if (price_usd !== undefined && price_usd !== null && price_usd !== "") {
      price = Number(price_usd);

      if (!Number.isFinite(price) || price < 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid price."
        });
      }
    }

    const result = await pool.query(
      `INSERT INTO listings
       (user_id, category_id, title, description,
        price_usd, price_type, country, city, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending')
       RETURNING *`,
      [
        req.user.id,
        category_id || null,
        title.trim(),
        description.trim(),
        price,
        price_type,
        country.trim(),
        city || null
      ]
    );

    res.status(201).json({
      success: true,
      message: "Advertisement submitted for review.",
      listing: result.rows[0]
    });

  } catch (error) {
    console.error(error.message);
    res.status(500).json({
      success: false,
      message: "Could not create advertisement."
    });
  }
});

// GET SINGLE APPROVED AD
router.get("/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({
        success: false,
        message: "Invalid advertisement ID."
      });
    }

    const result = await pool.query(
      `SELECT l.*, c.name AS category_name
       FROM listings l
       LEFT JOIN categories c ON c.id = l.category_id
       WHERE l.id = $1 AND l.status = 'approved'`,
      [id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Advertisement not found."
      });
    }

    res.json({
      success: true,
      listing: result.rows[0]
    });

  } catch (error) {
    console.error(error.message);
    res.status(500).json({
      success: false,
      message: "Could not load advertisement."
    });
  }
});

module.exports = router;
