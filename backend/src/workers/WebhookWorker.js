const axios = require('axios');
const crypto = require('crypto');
const { query } = require('../config/db');

function calculateRetryDelay(attempts) {
  const isTest = process.env.WEBHOOK_RETRY_INTERVALS_TEST === 'true';
  if (isTest) {
    switch (attempts) {
      case 1: return 5;
      case 2: return 10;
      case 3: return 15;
      case 4: return 20;
      default: return 20;
    }
  } else {
    switch (attempts) {
      case 1: return 60;
      case 2: return 300;
      case 3: return 1800;
      case 4: return 7200;
      default: return 7200;
    }
  }
}

async function deliverWebhook(job) {
  const { webhookLogId, merchantId, event, payload } = job.data;
  console.log(`Processing Webhook Job for log: ${webhookLogId}`);

  try {
    // 1. Fetch merchant details
    const mRes = await query('SELECT webhook_url, webhook_secret FROM merchants WHERE id = $1', [merchantId]);
    if (mRes.rows.length === 0) {
      console.error(`Merchant ${merchantId} not found.`);
      return;
    }
    const merchant = mRes.rows[0];

    if (!merchant.webhook_url) {
      console.log(`Merchant ${merchantId} has no webhook URL configured.`);
      return;
    }

    // 2. Fetch current attempts count
    const logRes = await query('SELECT attempts FROM webhook_logs WHERE id = $1', [webhookLogId]);
    if (logRes.rows.length === 0) {
      console.error(`Webhook log ${webhookLogId} not found.`);
      return;
    }
    const currentAttempts = logRes.rows[0].attempts;
    const nextAttemptsCount = currentAttempts + 1;

    // 3. Generate HMAC signature
    const payloadStr = JSON.stringify(payload);
    const signature = crypto
      .createHmac('sha256', merchant.webhook_secret || '')
      .update(payloadStr)
      .digest('hex');

    console.log(`Delivering to ${merchant.webhook_url} with signature ${signature}`);

    let responseCode = null;
    let responseBody = '';
    let success = false;

    // 4. Send POST request
    try {
      const response = await axios.post(merchant.webhook_url, payload, {
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signature,
        },
        timeout: 5000,
      });

      responseCode = response.status;
      responseBody = typeof response.data === 'object' ? JSON.stringify(response.data) : String(response.data);
      if (responseCode >= 200 && responseCode < 300) {
        success = true;
      }
    } catch (err) {
      if (err.response) {
        responseCode = err.response.status;
        responseBody = typeof err.response.data === 'object' ? JSON.stringify(err.response.data) : String(err.response.data);
      } else {
        responseCode = 0;
        responseBody = err.message;
      }
      console.log(`Delivery attempt ${nextAttemptsCount} failed: ${responseBody}`);
    }

    const now = new Date();

    // 5. Update database log
    if (success) {
      await query(
        `UPDATE webhook_logs 
         SET status = 'success', attempts = $1, last_attempt_at = $2, response_code = $3, response_body = $4, next_retry_at = NULL
         WHERE id = $5`,
        [nextAttemptsCount, now, responseCode, responseBody.substring(0, 1000), webhookLogId]
      );
      console.log(`Webhook log ${webhookLogId} marked as success.`);
    } else {
      if (nextAttemptsCount < 5) {
        const delaySec = calculateRetryDelay(nextAttemptsCount);
        const nextRetry = new Date(now.getTime() + delaySec * 1000);

        await query(
          `UPDATE webhook_logs 
           SET status = 'pending', attempts = $1, last_attempt_at = $2, response_code = $3, response_body = $4, next_retry_at = $5
           WHERE id = $6`,
          [nextAttemptsCount, now, responseCode, responseBody.substring(0, 1000), nextRetry, webhookLogId]
        );
        console.log(`Webhook log ${webhookLogId} marked as pending for retry at ${nextRetry.toISOString()} (after ${delaySec}s).`);
      } else {
        await query(
          `UPDATE webhook_logs 
           SET status = 'failed', attempts = $1, last_attempt_at = $2, response_code = $3, response_body = $4, next_retry_at = NULL
           WHERE id = $5`,
          [nextAttemptsCount, now, responseCode, responseBody.substring(0, 1000), webhookLogId]
        );
        console.log(`Webhook log ${webhookLogId} marked as failed permanently.`);
      }
    }
  } catch (err) {
    console.error(`Error in deliverWebhook for log ${webhookLogId}:`, err);
    throw err;
  }
}

module.exports = { deliverWebhook };
