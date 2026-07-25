const { query } = require('../config/db');
const { webhookQueue } = require('../config/queue');

async function checkAndEnqueuePendingWebhooks() {
  try {
    const result = await query(`
      UPDATE webhook_logs
      SET next_retry_at = CURRENT_TIMESTAMP + INTERVAL '1 minute'
      WHERE id IN (
        SELECT id FROM webhook_logs
        WHERE status = 'pending' AND next_retry_at <= CURRENT_TIMESTAMP
        ORDER BY next_retry_at ASC
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, merchant_id, event, payload
    `);

    if (result.rows.length > 0) {
      console.log(`Scheduler found ${result.rows.length} pending webhook(s) to retry.`);
      for (const log of result.rows) {
        await webhookQueue.add('DeliverWebhookJob', {
          webhookLogId: log.id,
          merchantId: log.merchant_id,
          event: log.event,
          payload: log.payload,
        });
        console.log(`Scheduler enqueued retry for webhook log ${log.id}`);
      }
    }
  } catch (err) {
    console.error('Error in checkAndEnqueuePendingWebhooks:', err);
  }
}

let timer = null;

function startScheduler(intervalMs = 2000) {
  console.log(`Starting webhook retry scheduler with interval ${intervalMs}ms...`);
  timer = setInterval(checkAndEnqueuePendingWebhooks, intervalMs);
}

function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { startScheduler, stopScheduler };
