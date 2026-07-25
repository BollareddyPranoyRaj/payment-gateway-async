const express = require('express');
const cors = require('cors');
const path = require('path');
const { Pool } = require('pg');
const { Queue } = require('bullmq');
const IORedis = require('ioredis');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Database connection
const dbUrl = process.env.DATABASE_URL || 'postgresql://gateway_user:gateway_pass@localhost:5432/payment_gateway';
const pool = new Pool({ connectionString: dbUrl });

// Redis & Queue connection
const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const redisConn = new IORedis(redisUrl, { maxRetriesPerRequest: null });
const webhookQueue = new Queue('webhook-queue', { connection: redisConn });

// Serve static dashboard files
app.use(express.static(path.join(__dirname, 'public')));

// HTML Routes
app.get('/dashboard/webhooks', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'webhooks.html'));
});

app.get('/dashboard/docs', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'docs.html'));
});

// Redirect root to webhooks
app.get('/', (req, res) => {
  res.redirect('/dashboard/webhooks');
});

// API Routes for Dashboard
// 1. Get current webhook config for test merchant
app.get('/dashboard/api/config', async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT webhook_url, webhook_secret FROM merchants WHERE email = 'test@example.com'"
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Test merchant not found' });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Database error' });
  }
});

// 2. Save webhook configuration
app.post('/dashboard/api/config', async (req, res) => {
  const { webhook_url } = req.body;
  try {
    const result = await pool.query(
      `UPDATE merchants 
       SET webhook_url = $1 
       WHERE email = 'test@example.com' 
       RETURNING webhook_url, webhook_secret`,
      [webhook_url || null]
    );
    return res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Database error' });
  }
});

// 3. Regenerate webhook secret
app.post('/dashboard/api/config/regenerate', async (req, res) => {
  // Generate random 24 character hex
  const newSecret = 'whsec_test_' + require('crypto').randomBytes(12).toString('hex');
  try {
    const result = await pool.query(
      `UPDATE merchants 
       SET webhook_secret = $1 
       WHERE email = 'test@example.com' 
       RETURNING webhook_url, webhook_secret`,
      [newSecret]
    );
    return res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Database error' });
  }
});

// 4. Get Webhook Logs for merchant
app.get('/dashboard/api/logs', async (req, res) => {
  try {
    const mRes = await pool.query("SELECT id FROM merchants WHERE email = 'test@example.com'");
    if (mRes.rows.length === 0) return res.status(404).json({ error: 'Merchant not found' });
    const merchantId = mRes.rows[0].id;

    const logsResult = await pool.query(
      `SELECT id, event, status, attempts, created_at, last_attempt_at, response_code
       FROM webhook_logs
       WHERE merchant_id = $1
       ORDER BY created_at DESC`,
      [merchantId]
    );
    return res.json(logsResult.rows);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Database error' });
  }
});

// 5. Send Test Webhook
app.post('/dashboard/api/logs/test', async (req, res) => {
  try {
    const mRes = await pool.query("SELECT id, webhook_url, webhook_secret FROM merchants WHERE email = 'test@example.com'");
    if (mRes.rows.length === 0) return res.status(404).json({ error: 'Merchant not found' });
    const merchant = mRes.rows[0];

    if (!merchant.webhook_url) {
      return res.status(400).json({ error: 'Webhook URL is not configured' });
    }

    const payload = {
      event: 'payment.success',
      timestamp: Math.floor(Date.now() / 1000),
      data: {
        payment: {
          id: 'pay_test_' + Math.random().toString(36).substring(2, 10),
          order_id: 'order_test_' + Math.random().toString(36).substring(2, 10),
          amount: 50000,
          currency: 'INR',
          method: 'upi',
          vpa: 'test@paytm',
          status: 'success',
          created_at: new Date().toISOString()
        }
      }
    };

    // Insert pending webhook log
    const logRes = await pool.query(
      `INSERT INTO webhook_logs (merchant_id, event, payload, status, attempts, next_retry_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [merchant.id, 'payment.success', payload, 'pending', 0, new Date()]
    );

    const logId = logRes.rows[0].id;

    // Enqueue
    await webhookQueue.add('DeliverWebhookJob', {
      webhookLogId: logId,
      merchantId: merchant.id,
      event: 'payment.success',
      payload,
    });

    return res.json({ message: 'Test webhook enqueued', id: logId });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Database error' });
  }
});

// 6. Manual Retry Webhook Log
app.post('/dashboard/api/logs/:id/retry', async (req, res) => {
  const { id } = req.params;
  try {
    const logRes = await pool.query(
      'SELECT id, merchant_id, event, payload FROM webhook_logs WHERE id = $1',
      [id]
    );

    if (logRes.rows.length === 0) {
      return res.status(404).json({ error: 'Webhook log not found' });
    }

    const log = logRes.rows[0];

    await pool.query(
      `UPDATE webhook_logs 
       SET status = 'pending', attempts = 0, next_retry_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [id]
    );

    // Enqueue
    await webhookQueue.add('DeliverWebhookJob', {
      webhookLogId: log.id,
      merchantId: log.merchant_id,
      event: log.event,
      payload: log.payload,
    });

    return res.json({ id: log.id, status: 'pending', message: 'Webhook retry scheduled' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Database error' });
  }
});

app.listen(port, () => {
  console.log(`Merchant Dashboard Service running on port ${port}`);
});
