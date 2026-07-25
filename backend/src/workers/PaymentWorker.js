const { query } = require('../config/db');
const { enqueueWebhook } = require('../utils/webhook');

async function processPayment(job) {
  const { paymentId } = job.data;
  console.log(`Processing Payment Job: ${paymentId}`);

  try {
    // 1. Fetch payment record
    const payRes = await query('SELECT * FROM payments WHERE id = $1', [paymentId]);
    if (payRes.rows.length === 0) {
      console.error(`Payment ${paymentId} not found in database.`);
      return;
    }
    const payment = payRes.rows[0];

    if (payment.status !== 'pending') {
      console.log(`Payment ${paymentId} already in status ${payment.status}, skipping.`);
      return;
    }

    // 2. Simulate payment processing delay
    const isTest = process.env.TEST_MODE === 'true';
    let delay = Math.floor(Math.random() * (10000 - 5000 + 1)) + 5000;
    if (isTest) {
      delay = process.env.TEST_PROCESSING_DELAY !== undefined 
        ? parseInt(process.env.TEST_PROCESSING_DELAY, 10) 
        : 1000;
    }
    console.log(`Waiting for delay of ${delay}ms...`);
    await new Promise(resolve => setTimeout(resolve, delay));

    // 3. Determine payment outcome
    let success = false;
    if (isTest) {
      const testVal = process.env.TEST_PAYMENT_SUCCESS;
      success = testVal === 'true' || testVal === undefined || testVal === '' || testVal === '1';
    } else {
      const rand = Math.random() * 100;
      if (payment.method === 'upi') {
        success = rand < 90;
      } else {
        success = rand < 95;
      }
    }

    // 4. Update status in database
    let updatedPayment;
    if (success) {
      const updateRes = await query(
        `UPDATE payments 
         SET status = 'success', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [paymentId]
      );
      updatedPayment = updateRes.rows[0];
      console.log(`Payment ${paymentId} processed successfully.`);

      // 5. Enqueue webhook
      await enqueueWebhook(payment.merchant_id, 'payment.success', { payment: updatedPayment });
    } else {
      const updateRes = await query(
        `UPDATE payments 
         SET status = 'failed', error_code = 'PAYMENT_PROCESSING_FAILED', error_description = 'Payment declined by issuer bank', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [paymentId]
      );
      updatedPayment = updateRes.rows[0];
      console.log(`Payment ${paymentId} failed processing.`);

      // 5. Enqueue webhook
      await enqueueWebhook(payment.merchant_id, 'payment.failed', { payment: updatedPayment });
    }
  } catch (err) {
    console.error(`Error processing payment ${paymentId}:`, err);
    throw err;
  }
}

module.exports = { processPayment };
