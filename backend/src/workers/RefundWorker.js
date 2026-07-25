const { query } = require('../config/db');
const { enqueueWebhook } = require('../utils/webhook');

async function processRefund(job) {
  const { refundId } = job.data;
  console.log(`Processing Refund Job: ${refundId}`);

  try {
    // 1. Fetch refund record
    const refRes = await query('SELECT * FROM refunds WHERE id = $1', [refundId]);
    if (refRes.rows.length === 0) {
      console.error(`Refund ${refundId} not found.`);
      return;
    }
    const refund = refRes.rows[0];

    if (refund.status !== 'pending') {
      console.log(`Refund ${refundId} already processed, skipping.`);
      return;
    }

    // 2. Fetch payment record
    const payRes = await query('SELECT * FROM payments WHERE id = $1', [refund.payment_id]);
    if (payRes.rows.length === 0) {
      console.error(`Payment ${refund.payment_id} not found.`);
      return;
    }
    const payment = payRes.rows[0];

    // Verify payment is refundable
    if (payment.status !== 'success' && payment.status !== 'refunded') {
      console.error(`Payment ${payment.id} status is ${payment.status}, cannot refund.`);
      return;
    }

    // Calculate total already refunded
    const refundSumRes = await query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM refunds WHERE payment_id = $1 AND id != $2 AND status = 'processed'",
      [payment.id, refundId]
    );
    const totalRefundedOthers = parseInt(refundSumRes.rows[0].total, 10);

    if (refund.amount > (payment.amount - totalRefundedOthers)) {
      console.error(`Refund amount ${refund.amount} exceeds available amount.`);
      return;
    }

    // 3. Simulate refund processing delay (3-5 seconds random)
    const isTest = process.env.TEST_MODE === 'true';
    let delay = Math.floor(Math.random() * (5000 - 3000 + 1)) + 3000;
    if (isTest) {
      delay = process.env.TEST_PROCESSING_DELAY !== undefined 
        ? parseInt(process.env.TEST_PROCESSING_DELAY, 10) 
        : 1000;
    }
    console.log(`Waiting for refund delay of ${delay}ms...`);
    await new Promise(resolve => setTimeout(resolve, delay));

    // 4. Update refund status in database
    const updateRefRes = await query(
      `UPDATE refunds 
       SET status = 'processed', processed_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [refundId]
    );
    const updatedRefund = updateRefRes.rows[0];
    console.log(`Refund ${refundId} processed successfully.`);

    // 5. Update payment status if full refund
    const totalRefundedIncludingThis = totalRefundedOthers + refund.amount;
    if (totalRefundedIncludingThis >= payment.amount) {
      await query("UPDATE payments SET status = 'refunded', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [payment.id]);
      console.log(`Payment ${payment.id} fully refunded.`);
    }

    // 6. Enqueue webhook delivery job for refund.processed event
    await enqueueWebhook(refund.merchant_id, 'refund.processed', { refund: updatedRefund });
  } catch (err) {
    console.error(`Error processing refund ${refundId}:`, err);
    throw err;
  }
}

module.exports = { processRefund };
