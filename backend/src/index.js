const express = require('express');
const cors = require('cors');
require('dotenv').config();
const { runMigrations } = require('./db/migrate');
const apiRouter = require('./routes/api');

const app = express();
const port = process.env.PORT || 8000;

app.use(cors());
app.use(express.json());

// Routes
app.use('/api/v1', apiRouter);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Run migrations and start server
async function startServer() {
  try {
    await runMigrations();
    app.listen(port, () => {
      console.log(`Payment API Server running on port ${port}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

startServer();
