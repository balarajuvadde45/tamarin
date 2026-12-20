const express = require('express');
const path = require('node:path');

for (const key of ['REDIS_URL', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN',
  'TWILIO_VERIFY_SERVICE_SID', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']) {
  process.env[key] = '';
}

for (const [project, port] of [['tamarin', 8080], ['tamarin_seller', 8081]]) {
  const site = express();
  const directory = path.resolve(__dirname, '../../..', project, 'build/web');
  site.use(express.static(directory, { maxAge: 0 }));
  site.listen(port, '127.0.0.1');
}
require('../dist/index.js');
