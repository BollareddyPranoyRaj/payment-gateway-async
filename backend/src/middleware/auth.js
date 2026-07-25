const { query } = require('../config/db');

async function authenticateMerchant(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  const apiSecret = req.headers['x-api-secret'];

  if (!apiKey || !apiSecret) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        description: 'Missing API credentials in headers'
      }
    });
  }

  try {
    const result = await query(
      'SELECT id, email, webhook_url, webhook_secret FROM merchants WHERE api_key = $1 AND api_secret = $2',
      [apiKey, apiSecret]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          description: 'Invalid API credentials'
        }
      });
    }

    req.merchant = result.rows[0];
    next();
  } catch (err) {
    console.error('Auth error:', err);
    return res.status(500).json({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        description: 'An internal error occurred during authentication'
      }
    });
  }
}

module.exports = { authenticateMerchant };
