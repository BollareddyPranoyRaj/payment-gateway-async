# Production-Ready Asynchronous Payment Gateway

This repository contains a production-ready asynchronous payment gateway system featuring asynchronous background job processing, secure webhook delivery with exponential backoff retries, an embeddable client JavaScript SDK, refund management, and idempotency protection.

---

## Architecture Overview

```mermaid
graph TD
    Client[Client Browser SDK] -->|1. Pay Request| Checkout[Checkout Service :3001]
    Checkout -->|2. Forward Payment| API[API Gateway Service :8000]
    API -->|3. Save pending payment| DB[(PostgreSQL DB)]
    API -->|4. Enqueue processing job| Redis[(Redis Job Queue)]
    
    Worker[Worker Service] -->|5. Consume job| Redis
    Worker -->|6. Process UPI/Card payment delay & logic| Worker
    Worker -->|7. Update status to Success/Failed| DB
    Worker -->|8. Enqueue Webhook job| Redis
    
    WebhookWorker[Webhook Worker] -->|9. Consume job & sign HMAC-SHA256| Redis
    WebhookWorker -->|10. POST Webhook| Merchant[Merchant Server :4000]
    WebhookWorker -->|11. Log outcome & schedule backoff retries| DB
```

---

## Setup & Running Instructions

### Prerequisites
- Docker and Docker Compose installed.

### Start with Docker Compose
To build and spin up the complete infrastructure (PostgreSQL, Redis, API, Worker, Checkout, Dashboard):

```bash
docker-compose up -d --build
```

The services will start on their respective ports:
- **API Server**: `http://localhost:8000`
- **Dashboard Service**: `http://localhost:3000`
- **Checkout Service**: `http://localhost:3001`
- **Redis**: `localhost:6379`
- **PostgreSQL**: `localhost:5432`

---

## Environment Variables

### API & Worker Services (`backend/`)
- `DATABASE_URL`: Postgres database connection string (e.g. `postgresql://gateway_user:gateway_pass@postgres:5432/payment_gateway`).
- `REDIS_URL`: Redis server connection string (e.g. `redis://redis:6379`).
- `TEST_MODE`: Set `true` to enable deterministic testing behavior.
- `TEST_PROCESSING_DELAY`: Delay in milliseconds for payment processing simulation (default: `1000ms`).
- `TEST_PAYMENT_SUCCESS`: Set `true`/`false` to force payment success/failure outcomes.
- `WEBHOOK_RETRY_INTERVALS_TEST`: Set `true` to run short webhook retry intervals (`0s`, `5s`, `10s`, `15s`, `20s`) for test verification.

### Checkout Service (`checkout/`)
- `DATABASE_URL`: Connection string for PostgreSQL.
- `API_URL`: Backend API URL (default: `http://api:8000`).

---

## API Endpoints

### 1. Create Order
- **POST** `/api/v1/orders`
- **Headers**:
  - `X-Api-Key`: Merchant API key.
  - `X-Api-Secret`: Merchant API secret.
- **Request Body**:
  ```json
  {
    "amount": 50000,
    "currency": "INR",
    "receipt": "receipt_123"
  }
  ```
- **Response 201**:
  ```json
  {
    "id": "order_NXhj67fGH2jk9mPq",
    "amount": 50000,
    "currency": "INR",
    "status": "created",
    "receipt": "receipt_123",
    "created_at": "2026-07-25T13:30:00Z"
  }
  ```

### 2. Create Payment
- **POST** `/api/v1/payments`
- **Headers**:
  - `X-Api-Key`: Merchant API key.
  - `X-Api-Secret`: Merchant API secret.
  - `Idempotency-Key` *(optional)*: Unique request ID string.
- **Request Body**:
  ```json
  {
    "order_id": "order_NXhj67fGH2jk9mPq",
    "method": "upi",
    "vpa": "user@paytm"
  }
  ```
- **Response 201**:
  ```json
  {
    "id": "pay_H8sK3jD9s2L1pQr",
    "order_id": "order_NXhj67fGH2jk9mPq",
    "amount": 50000,
    "currency": "INR",
    "method": "upi",
    "vpa": "user@paytm",
    "status": "pending",
    "created_at": "2026-07-25T13:31:00Z"
  }
  ```

### 3. Capture Payment
- **POST** `/api/v1/payments/:payment_id/capture`
- **Response 200**:
  ```json
  {
    "id": "pay_H8sK3jD9s2L1pQr",
    "order_id": "order_NXhj67fGH2jk9mPq",
    "amount": 50000,
    "currency": "INR",
    "method": "upi",
    "status": "success",
    "captured": true,
    "created_at": "2026-07-25T13:31:00Z",
    "updated_at": "2026-07-25T13:32:00Z"
  }
  ```

### 4. Create Refund
- **POST** `/api/v1/payments/:payment_id/refunds`
- **Request Body**:
  ```json
  {
    "amount": 50000,
    "reason": "Customer requested refund"
  }
  ```
- **Response 201**:
  ```json
  {
    "id": "rfnd_K9pL2mN4oQ5r",
    "payment_id": "pay_H8sK3jD9s2L1pQr",
    "amount": 50000,
    "reason": "Customer requested refund",
    "status": "pending",
    "created_at": "2026-07-25T13:33:00Z"
  }
  ```

### 5. Get Refund Status
- **GET** `/api/v1/refunds/:refund_id`
- **Response 200**:
  ```json
  {
    "id": "rfnd_K9pL2mN4oQ5r",
    "payment_id": "pay_H8sK3jD9s2L1pQr",
    "amount": 50000,
    "reason": "Customer requested refund",
    "status": "processed",
    "created_at": "2026-07-25T13:33:00Z",
    "processed_at": "2026-07-25T13:33:05Z"
  }
  ```

### 6. List Webhook Logs
- **GET** `/api/v1/webhooks?limit=10&offset=0`
- **Response 200**:
  ```json
  {
    "data": [
      {
        "id": "550e8400-e29b-41d4-a716-446655440001",
        "event": "payment.success",
        "status": "success",
        "attempts": 1,
        "created_at": "2026-07-25T13:31:10Z",
        "last_attempt_at": "2026-07-25T13:31:11Z",
        "response_code": 200
      }
    ],
    "total": 1,
    "limit": 10,
    "offset": 0
  }
  ```

### 7. Retry Webhook Log Manual
- **POST** `/api/v1/webhooks/:webhook_id/retry`
- **Response 200**:
  ```json
  {
    "id": "550e8400-e29b-41d4-a716-446655440001",
    "status": "pending",
    "message": "Webhook retry scheduled"
  }
  ```

### 8. Queue Status (Health / Evaluation)
- **GET** `/api/v1/test/jobs/status` (Unauthenticated)
- **Response 200**:
  ```json
  {
    "pending": 0,
    "processing": 0,
    "completed": 5,
    "failed": 0,
    "worker_status": "running"
  }
  ```

---

## Webhook Signatures & Verification

When events like `payment.success` occur, a POST request is sent to your webhook URL.
The header `X-Webhook-Signature` contains an HMAC hex digest generated using SHA-256 with the merchant's configured `webhook_secret` as the key.

### Verification Code Example (Node.js)
```javascript
const crypto = require('crypto');

function verifyWebhook(payload, signature, secret) {
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(payload))
    .digest('hex');
  
  return signature === expectedSignature;
}
```

---

## JS SDK Integration Guide

Load the SDK onto your checkout page:
```html
<script src="http://localhost:3001/checkout.js"></script>
```

Launch the widget modal in your client code:
```html
<button id="pay-button">Pay Now</button>

<script>
document.getElementById('pay-button').addEventListener('click', function() {
  const checkout = new PaymentGateway({
    key: 'key_test_abc123',
    orderId: 'order_xyz123', // Create this order on your backend first
    onSuccess: function(response) {
      console.log('Payment successful. ID:', response.paymentId);
    },
    onFailure: function(error) {
      console.log('Payment failed:', error);
    }
  });
  
  checkout.open();
});
</script>
```

---

## Testing Webhook Retries

To test the complete webhook retry cycle in under a minute:
1. Configure `WEBHOOK_RETRY_INTERVALS_TEST=true` in `docker-compose.yml` (on the `worker` service).
2. Start the test merchant receiver app:
   ```bash
   cd test-merchant && npm install && node webhook-receiver.js
   ```
3. Set your webhook URL in the dashboard to `http://host.docker.internal:4000/webhook` (Mac/Windows) or `http://172.17.0.1:4000/webhook` (Linux).
4. Run a test payment and verify that webhook attempts are logged and retried dynamically.
