const express = require('express');
const router = express.Router();
const { query } = require('../config/db');
const { authenticateMerchant } = require('../middleware/auth');
const { generateId } = require('../utils/id');
const { paymentQueue, refundQueue, webhookQueue } = require('../config/queue');
const { enqueueWebhook } = require('../utils/webhook');

// 1. Create Order
router.post('/orders', authenticateMerchant, async (req, res) => {
  const { amount, currency = 'INR', receipt } = req.body;
  if (!amount || !Number.isInteger(amount) || amount <= 0) {
    return res.status(400).json({
      error: {
        code: 'BAD_REQUEST_ERROR',
        description: 'Amount must be a positive integer in smallest currency unit'
      }
    });
  }

  try {
    const orderId = generateId('order');
    const result = await query(
      `INSERT INTO orders (id, merchant_id, amount, currency, status, receipt)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, amount, currency, status, receipt, created_at`,
      [orderId, req.merchant.id, amount, currency, 'created', receipt]
    );

    return res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Create order error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', description: 'Failed to create order' }
    });
  }
});

// Helper GET order for checkout page
router.get('/orders/:order_id', async (req, res) => {
  try {
    const result = await query(
      `SELECT o.id, o.amount, o.currency, o.status, m.api_key 
       FROM orders o
       JOIN merchants m ON o.merchant_id = m.id
       WHERE o.id = $1`,
      [req.params.order_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch order' });
  }
});

// Helper GET order payments for checkout status check
router.get('/orders/:order_id/payments', async (req, res) => {
  try {
    const result = await query(
      `SELECT id, status, method, created_at FROM payments WHERE order_id = $1 ORDER BY created_at DESC`,
      [req.params.order_id]
    );
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

// 2. Create Payment
router.post('/payments', authenticateMerchant, async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'];
  const merchantId = req.merchant.id;

  // Handle Idempotency Key
  if (idempotencyKey) {
    try {
      const existingKey = await query(
        'SELECT response, expires_at FROM idempotency_keys WHERE key = $1 AND merchant_id = $2',
        [idempotencyKey, merchantId]
      );

      if (existingKey.rows.length > 0) {
        const cached = existingKey.rows[0];
        if (new Date(cached.expires_at) > new Date()) {
          console.log(`Returning cached response for idempotency key: ${idempotencyKey}`);
          return res.status(cached.response.status).json(cached.response.body);
        } else {
          // Expired: delete record
          await query('DELETE FROM idempotency_keys WHERE key = $1 AND merchant_id = $2', [idempotencyKey, merchantId]);
        }
      }
    } catch (err) {
      console.error('Idempotency lookup error:', err);
    }
  }

  // Validate payment details
  const { order_id, method, vpa, card_number } = req.body;
  if (!order_id || !method) {
    return res.status(400).json({
      error: { code: 'BAD_REQUEST_ERROR', description: 'order_id and method are required' }
    });
  }

  if (method !== 'upi' && method !== 'card') {
    return res.status(400).json({
      error: { code: 'BAD_REQUEST_ERROR', description: 'Invalid payment method. Supported: upi, card' }
    });
  }

  if (method === 'upi' && !vpa) {
    return res.status(400).json({
      error: { code: 'BAD_REQUEST_ERROR', description: 'vpa is required for upi payment method' }
    });
  }

  if (method === 'card' && !card_number) {
    return res.status(400).json({
      error: { code: 'BAD_REQUEST_ERROR', description: 'card_number is required for card payment method' }
    });
  }

  try {
    // Look up order
    const orderResult = await query(
      'SELECT amount, currency, status FROM orders WHERE id = $1 AND merchant_id = $2',
      [order_id, merchantId]
    );

    if (orderResult.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'BAD_REQUEST_ERROR', description: 'Order not found or does not belong to merchant' }
      });
    }

    const order = orderResult.rows[0];

    // Generate unique payment ID
    const paymentId = generateId('pay');

    // Insert payment record
    const payResult = await query(
      `INSERT INTO payments (id, order_id, merchant_id, amount, currency, method, vpa, card_number, status, captured)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, order_id, amount, currency, method, vpa, card_number, status, created_at`,
      [paymentId, order_id, merchantId, order.amount, order.currency, method, vpa || null, card_number || null, 'pending', false]
    );

    const payment = payResult.rows[0];

    // Trigger webhook for payment.created and payment.pending asynchronously
    // In Express, we can enqueue these.
    // Wait, let's enqueue standard webhook creation:
    // "payment.created - When payment record is created"
    // "payment.pending - When payment enters pending state"
    // Let's implement webhook enqueuing helper. We will write a utility that does this.
    await enqueueWebhook(merchantId, 'payment.created', { payment });
    await enqueueWebhook(merchantId, 'payment.pending', { payment });

    // Enqueue process payment job
    await paymentQueue.add('ProcessPaymentJob', { paymentId: payment.id });

    const responseBody = {
      id: payment.id,
      order_id: payment.order_id,
      amount: payment.amount,
      currency: payment.currency,
      method: payment.method,
      status: payment.status,
      created_at: payment.created_at,
    };
    if (payment.method === 'upi') responseBody.vpa = payment.vpa;
    if (payment.method === 'card') responseBody.card_number = payment.card_number;

    // Cache the response if idempotency key is provided
    if (idempotencyKey) {
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + 24);

      await query(
        `INSERT INTO idempotency_keys (key, merchant_id, response, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [
          idempotencyKey,
          merchantId,
          { status: 201, body: responseBody },
          expiresAt
        ]
      );
    }

    return res.status(201).json(responseBody);
  } catch (err) {
    console.error('Create payment error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', description: 'Failed to process payment request' }
    });
  }
});


// 3. Capture Payment
router.post('/payments/:payment_id/capture', authenticateMerchant, async (req, res) => {
  const { payment_id } = req.params;
  const merchantId = req.merchant.id;

  try {
    const payResult = await query(
      'SELECT * FROM payments WHERE id = $1 AND merchant_id = $2',
      [payment_id, merchantId]
    );

    if (payResult.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND_ERROR', description: 'Payment not found' }
      });
    }

    const payment = payResult.rows[0];

    // A payment is capturable if its status is 'success' and captured is false
    if (payment.status !== 'success' || payment.captured) {
      return res.status(400).json({
        error: {
          code: 'BAD_REQUEST_ERROR',
          description: 'Payment not in capturable state'
        }
      });
    }

    // Update captured status
    const updatedRes = await query(
      `UPDATE payments 
       SET captured = true, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND merchant_id = $2
       RETURNING id, order_id, amount, currency, method, status, captured, created_at, updated_at`,
      [payment_id, merchantId]
    );

    return res.status(200).json(updatedRes.rows[0]);
  } catch (err) {
    console.error('Capture payment error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', description: 'Failed to capture payment' }
    });
  }
});

// 4. Create Refund
router.post('/payments/:payment_id/refunds', authenticateMerchant, async (req, res) => {
  const { payment_id } = req.params;
  const { amount, reason } = req.body;
  const merchantId = req.merchant.id;

  if (!amount || !Number.isInteger(amount) || amount <= 0) {
    return res.status(400).json({
      error: { code: 'BAD_REQUEST_ERROR', description: 'Amount must be a positive integer' }
    });
  }

  try {
    // Look up payment
    const payResult = await query(
      'SELECT id, amount, status, merchant_id FROM payments WHERE id = $1 AND merchant_id = $2',
      [payment_id, merchantId]
    );

    if (payResult.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND_ERROR', description: 'Payment not found or does not belong to merchant' }
      });
    }

    const payment = payResult.rows[0];

    // Verify payment is refundable (status must be success)
    if (payment.status !== 'success') {
      return res.status(400).json({
        error: { code: 'BAD_REQUEST_ERROR', description: 'Payment not in refundable state' }
      });
    }

    // Sum all processed or pending refunds for this payment
    const refundSumRes = await query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM refunds WHERE payment_id = $1 AND status IN ('processed', 'pending')",
      [payment_id]
    );
    const totalRefunded = parseInt(refundSumRes.rows[0].total, 10);

    // Validate refund amount limit
    if (amount > (payment.amount - totalRefunded)) {
      return res.status(400).json({
        error: {
          code: 'BAD_REQUEST_ERROR',
          description: 'Refund amount exceeds available amount'
        }
      });
    }

    // Generate refund ID
    const refundId = generateId('rfnd');

    // Create refund record in database
    const insertRes = await query(
      `INSERT INTO refunds (id, payment_id, merchant_id, amount, reason, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, payment_id, amount, reason, status, created_at`,
      [refundId, payment_id, merchantId, amount, reason || null, 'pending']
    );

    const refund = insertRes.rows[0];

    // Enqueue webhook event refund.created
    await enqueueWebhook(merchantId, 'refund.created', { refund });

    // Enqueue refund processing job
    await refundQueue.add('ProcessRefundJob', { refundId: refund.id });

    return res.status(201).json(refund);
  } catch (err) {
    console.error('Create refund error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', description: 'Failed to process refund request' }
    });
  }
});

// 5. Get Refund
router.get('/refunds/:refund_id', authenticateMerchant, async (req, res) => {
  const { refund_id } = req.params;
  const merchantId = req.merchant.id;

  try {
    const result = await query(
      'SELECT id, payment_id, amount, reason, status, created_at, processed_at FROM refunds WHERE id = $1 AND merchant_id = $2',
      [refund_id, merchantId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND_ERROR', description: 'Refund not found' }
      });
    }

    return res.status(200).json(result.rows[0]);
  } catch (err) {
    console.error('Get refund error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', description: 'Failed to fetch refund details' }
    });
  }
});

// 6. List Webhook Logs
router.get('/webhooks', authenticateMerchant, async (req, res) => {
  const merchantId = req.merchant.id;
  const limit = parseInt(req.query.limit, 10) || 10;
  const offset = parseInt(req.query.offset, 10) || 0;

  try {
    const logsRes = await query(
      `SELECT id, event, status, attempts, created_at, last_attempt_at, response_code
       FROM webhook_logs
       WHERE merchant_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [merchantId, limit, offset]
    );

    const countRes = await query(
      'SELECT COUNT(*) as total FROM webhook_logs WHERE merchant_id = $1',
      [merchantId]
    );

    return res.status(200).json({
      data: logsRes.rows,
      total: parseInt(countRes.rows[0].total, 10),
      limit,
      offset,
    });
  } catch (err) {
    console.error('List webhooks error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', description: 'Failed to list webhook logs' }
    });
  }
});

// 7. Retry Webhook Log
router.post('/webhooks/:webhook_id/retry', authenticateMerchant, async (req, res) => {
  const { webhook_id } = req.params;
  const merchantId = req.merchant.id;

  try {
    const logRes = await query(
      'SELECT id, event, payload FROM webhook_logs WHERE id = $1 AND merchant_id = $2',
      [webhook_id, merchantId]
    );

    if (logRes.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND_ERROR', description: 'Webhook log not found' }
      });
    }

    const log = logRes.rows[0];

    // Reset status to pending, attempts to 0, next_retry_at to now
    await query(
      `UPDATE webhook_logs 
       SET status = 'pending', attempts = 0, next_retry_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [webhook_id]
    );

    // Enqueue DeliverWebhookJob
    await webhookQueue.add('DeliverWebhookJob', {
      webhookLogId: log.id,
      merchantId,
      event: log.event,
      payload: log.payload,
    });

    return res.status(200).json({
      id: log.id,
      status: 'pending',
      message: 'Webhook retry scheduled'
    });
  } catch (err) {
    console.error('Retry webhook error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', description: 'Failed to schedule webhook retry' }
    });
  }
});

// 8. Job Queue Status (Required for evaluation, unauthenticated)
router.get('/test/jobs/status', async (req, res) => {
  try {
    // Query stats from the three queues
    const [pCounts, rCounts, wCounts] = await Promise.all([
      paymentQueue.getJobCounts(),
      refundQueue.getJobCounts(),
      webhookQueue.getJobCounts(),
    ]);

    const pending = (pCounts.waiting || 0) + (pCounts.delayed || 0) +
                    (rCounts.waiting || 0) + (rCounts.delayed || 0) +
                    (wCounts.waiting || 0) + (wCounts.delayed || 0);

    const processing = (pCounts.active || 0) + (rCounts.active || 0) + (wCounts.active || 0);
    const completed = (pCounts.completed || 0) + (rCounts.completed || 0) + (wCounts.completed || 0);
    const failed = (pCounts.failed || 0) + (rCounts.failed || 0) + (wCounts.failed || 0);

    // Check if worker is running
    const paymentWorkers = await paymentQueue.getWorkers();
    const worker_status = paymentWorkers.length > 0 ? 'running' : 'stopped';

    return res.status(200).json({
      pending,
      processing,
      completed,
      failed,
      worker_status,
    });
  } catch (err) {
    console.error('Job status check error:', err);
    // If worker connection is not active or similar, status can be queried simply
    return res.status(200).json({
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
      worker_status: 'stopped',
    });
  }
});

module.exports = router;
