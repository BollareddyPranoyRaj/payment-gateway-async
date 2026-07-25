const express = require('express');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
const { Pool } = require('pg');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

// Database connection pool
const dbUrl = process.env.DATABASE_URL || 'postgresql://gateway_user:gateway_pass@localhost:5432/payment_gateway';
const pool = new Pool({ connectionString: dbUrl });

// Serve static files (including checkout.js bundled SDK)
app.use(express.static(path.join(__dirname, 'public')));

// Serve checkout HTML page
app.get('/checkout', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'checkout.html'));
});

// Proxy endpoint to execute payment without exposing api_secret to client
app.post('/checkout/pay', async (req, res) => {
  const { order_id, method, vpa, card_number } = req.body;
  if (!order_id || !method) {
    return res.status(400).json({ error: 'order_id and method are required' });
  }

  try {
    // 1. Look up merchant API credentials for the order's merchant
    const queryResult = await pool.query(
      `SELECT m.api_key, m.api_secret 
       FROM orders o
       JOIN merchants m ON o.merchant_id = m.id
       WHERE o.id = $1`,
      [order_id]
    );

    if (queryResult.rows.length === 0) {
      return res.status(400).json({ error: 'Order not found' });
    }

    const { api_key, api_secret } = queryResult.rows[0];

    // 2. Call backend API POST /api/v1/payments
    const apiBase = process.env.API_URL || 'http://localhost:8000';
    console.log(`Proxying payment to API server: ${apiBase}/api/v1/payments`);

    // Forward Idempotency-Key if sent by client
    const headers = {
      'Content-Type': 'application/json',
      'X-Api-Key': api_key,
      'X-Api-Secret': api_secret,
    };
    if (req.headers['idempotency-key']) {
      headers['Idempotency-Key'] = req.headers['idempotency-key'];
    }

    const payResponse = await axios.post(`${apiBase}/api/v1/payments`, {
      order_id,
      method,
      vpa,
      card_number
    }, { headers, validateStatus: () => true });

    return res.status(payResponse.status).json(payResponse.data);
  } catch (err) {
    console.error('Payment proxy error:', err);
    return res.status(500).json({ error: 'Failed to proxy payment execution' });
  }
});

app.listen(port, () => {
  console.log(`Checkout Service running on port ${port}`);
});
