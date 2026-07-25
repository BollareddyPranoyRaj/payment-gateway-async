const { query } = require('../config/db');
const { webhookQueue } = require('../config/queue');

async function enqueueWebhook(merchantId, event, data) {
  try {
    const mRes = await query('SELECT webhook_url, webhook_secret FROM merchants WHERE id = $1', [merchantId]);
    if (mRes.rows.length === 0) return;
    const merchant = mRes.rows[0];
    if (!merchant.webhook_url) {
      console.log(`Skipping webhook for merchant ${merchantId} as webhook_url is not configured.`);
      return;
    }

    const payload = {
      event,
      timestamp: Math.floor(Date.now() / 1000),
      data,
    };

    const logRes = await query(
      `INSERT INTO webhook_logs (merchant_id, event, payload, status, attempts, next_retry_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [merchantId, event, payload, 'pending', 0, new Date()]
    );

    const logId = logRes.rows[0].id;

    await webhookQueue.add('DeliverWebhookJob', {
      webhookLogId: logId,
      merchantId,
      event,
      payload,
    });
    console.log(`Enqueued webhook job ${event} for log id ${logId}`);
  } catch (err) {
    console.error('Failed to enqueue webhook:', err);
  }
}

module.exports = { enqueueWebhook };
