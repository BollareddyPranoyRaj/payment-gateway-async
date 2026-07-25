const { Worker } = require('bullmq');
const { connection } = require('../config/queue');
const { processPayment } = require('./PaymentWorker');
const { deliverWebhook } = require('./WebhookWorker');
const { processRefund } = require('./RefundWorker');
const { startScheduler, stopScheduler } = require('./scheduler');

console.log('Starting Payment Gateway Worker Service...');

const paymentWorker = new Worker('payment-queue', processPayment, { connection });
const webhookWorker = new Worker('webhook-queue', deliverWebhook, { connection });
const refundWorker = new Worker('refund-queue', processRefund, { connection });

paymentWorker.on('completed', (job) => {
  console.log(`Payment Job ${job.id} completed.`);
});
paymentWorker.on('failed', (job, err) => {
  console.error(`Payment Job ${job.id} failed:`, err);
});

webhookWorker.on('completed', (job) => {
  console.log(`Webhook Job ${job.id} completed.`);
});
webhookWorker.on('failed', (job, err) => {
  console.error(`Webhook Job ${job.id} failed:`, err);
});

refundWorker.on('completed', (job) => {
  console.log(`Refund Job ${job.id} completed.`);
});
refundWorker.on('failed', (job, err) => {
  console.error(`Refund Job ${job.id} failed:`, err);
});

// Start scheduler to poll for retries every 3 seconds
startScheduler(3000);

// Graceful shutdown
async function shutdown() {
  console.log('Shutting down workers...');
  stopScheduler();
  await Promise.all([
    paymentWorker.close(),
    webhookWorker.close(),
    refundWorker.close(),
  ]);
  console.log('Workers closed.');
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
