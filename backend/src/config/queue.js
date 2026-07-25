const { Queue } = require('bullmq');
const IORedis = require('ioredis');
require('dotenv').config();

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });

const paymentQueue = new Queue('payment-queue', { connection });
const webhookQueue = new Queue('webhook-queue', { connection });
const refundQueue = new Queue('refund-queue', { connection });

module.exports = {
  paymentQueue,
  webhookQueue,
  refundQueue,
  connection,
};
