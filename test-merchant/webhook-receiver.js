const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const path = require('path');

const app = express();
app.use(express.json());

// In-memory array to track received webhooks in this session
const receivedWebhooks = [];

// Serve static assets if any
app.use(express.static(path.join(__dirname, 'public')));

// Storefront Route: Creates an order on the API gateway and renders a checkout page
app.get('/', async (req, res) => {
  try {
    // 1. Create order on payment API
    const apiBase = process.env.API_URL || 'http://localhost:8000';
    console.log(`Creating order on API Gateway: ${apiBase}/api/v1/orders`);
    
    const orderRes = await axios.post(`${apiBase}/api/v1/orders`, {
      amount: 50000, // ₹500.00
      currency: 'INR',
      receipt: 'store_receipt_' + Math.floor(Math.random() * 100000)
    }, {
      headers: {
        'X-Api-Key': 'key_test_abc123',
        'X-Api-Secret': 'secret_test_xyz789',
        'Content-Type': 'application/json'
      }
    });

    const order = orderRes.data;

    // Send storefront HTML with the order details pre-populated
    res.send(`
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Gizmo Store - Checkout</title>
        <style>
          :root {
            --bg: #090d16;
            --card-bg: #111726;
            --border: rgba(255, 255, 255, 0.08);
            --accent: #6366f1;
            --accent-glow: rgba(99, 102, 241, 0.3);
            --text: #f3f4f6;
            --text-muted: #9ca3af;
          }
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body {
            background-color: var(--bg);
            color: var(--text);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            display: flex;
            align-items: center;
            justify-content: center;
            min-height: 100vh;
            padding: 20px;
          }
          .checkout-card {
            background: var(--card-bg);
            border: 1px solid var(--border);
            border-radius: 20px;
            width: 100%;
            max-width: 450px;
            padding: 30px;
            box-shadow: 0 20px 40px -15px rgba(0, 0, 0, 0.7);
            text-align: center;
          }
          .logo {
            font-size: 24px;
            font-weight: 800;
            background: linear-gradient(135deg, #a5b4fc, #6366f1);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            margin-bottom: 24px;
          }
          .item-detail {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 16px 0;
            border-bottom: 1px solid var(--border);
            margin-bottom: 20px;
            font-size: 14px;
          }
          .price {
            font-size: 24px;
            font-weight: 700;
            margin-bottom: 30px;
            color: white;
          }
          .btn {
            display: block;
            width: 100%;
            background: var(--accent);
            color: white;
            border: none;
            padding: 14px;
            border-radius: 12px;
            font-size: 16px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.2s ease;
            box-shadow: 0 4px 14px var(--accent-glow);
          }
          .btn:hover {
            transform: translateY(-1px);
            opacity: 0.95;
          }
          .status {
            margin-top: 20px;
            font-size: 13px;
            color: var(--text-muted);
            line-height: 1.5;
          }
          .webhook-list {
            margin-top: 24px;
            text-align: left;
            background: rgba(0,0,0,0.2);
            padding: 12px;
            border-radius: 8px;
            border: 1px solid var(--border);
            max-height: 150px;
            overflow-y: auto;
          }
          .webhook-item {
            font-family: monospace;
            font-size: 11px;
            margin-bottom: 6px;
            border-bottom: 1px solid rgba(255,255,255,0.03);
            padding-bottom: 4px;
          }
        </style>
      </head>
      <body>
        <div class="checkout-card">
          <div class="logo">GIZMO LABS</div>
          <div style="font-size: 15px; margin-bottom: 6px;">Premium Developer Subscription</div>
          <div class="price">₹500.00</div>
          
          <div class="item-detail">
            <span style="color: var(--text-muted);">Order ID</span>
            <span style="font-family: monospace;">${order.id}</span>
          </div>

          <button id="pay-button" class="btn">Pay with Gateway</button>
          
          <div class="status" id="status-text">Click the button above to pay securely inside the iframe modal SDK.</div>

          <div style="margin-top: 30px; text-align: left; font-size: 12px; font-weight: 600; color: var(--text-muted);">
            Live Webhook Events Received (from localhost:4000/webhook):
          </div>
          <div class="webhook-list" id="webhook-list">
            <div style="color: var(--text-muted); font-size: 11px; text-align: center; margin-top: 10px;">Waiting for webhooks...</div>
          </div>
        </div>

        <!-- Load SDK -->
        <script src="http://localhost:3001/checkout.js"></script>
        <script>
          document.getElementById('pay-button').addEventListener('click', function() {
            const checkout = new PaymentGateway({
              key: 'key_test_abc123',
              orderId: '${order.id}',
              onSuccess: function(response) {
                console.log('Payment success callback inside merchant page:', response);
                document.getElementById('status-text').innerHTML = '<span style="color: #10b981; font-weight: 600;">✅ Success! Payment Completed. ID: ' + response.paymentId + '</span>';
              },
              onFailure: function(error) {
                console.log('Payment failure callback inside merchant page:', error);
                document.getElementById('status-text').innerHTML = '<span style="color: #ef4444; font-weight: 600;">❌ Payment Failed.</span>';
              }
            });
            checkout.open();
          });

          // Poll merchant webhook logs to show them live in storefront UI
          setInterval(async () => {
            try {
              const res = await fetch('/webhooks-list');
              const data = await res.json();
              const container = document.getElementById('webhook-list');
              if (data.length > 0) {
                container.innerHTML = data.map(w => \`
                  <div class="webhook-item">
                    <span style="color: #6366f1;">\${w.event}</span> - \${new Date(w.receivedAt).toLocaleTimeString()}
                  </div>
                \`).join('');
              }
            } catch (err) {}
          }, 1500);
        </script>
      </body>
      </html>
    `);
  } catch (err) {
    console.error('Storefront error:', err);
    res.status(500).send('Error initiating storefront checkout order: ' + err.message);
  }
});

// Helper route to get webhooks list in storefront
app.get('/webhooks-list', (req, res) => {
  res.json(receivedWebhooks);
});

// Webhook endpoint: Verifies HMAC signature and logs request
app.post('/webhook', (req, res) => {
  const signature = req.headers['x-webhook-signature'];
  const payload = JSON.stringify(req.body);
  
  // Verify signature using the test secret
  const expectedSignature = crypto
    .createHmac('sha256', 'whsec_test_abc123')
    .update(payload)
    .digest('hex');
  
  if (signature !== expectedSignature) {
    console.log('❌ Invalid signature on webhook event:', req.body.event);
    return res.status(401).send('Invalid signature');
  }
  
  console.log(`✅ Webhook signature verified for event: ${req.body.event}`);
  
  // Push to memory store
  receivedWebhooks.unshift({
    event: req.body.event,
    receivedAt: new Date().toISOString()
  });

  res.status(200).send('OK');
});

app.listen(4000, () => {
  console.log('Test merchant app running on port 4000');
});
