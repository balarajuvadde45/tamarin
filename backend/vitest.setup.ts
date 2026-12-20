process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-test-signing-key-not-for-release';
process.env.TWILIO_ACCOUNT_SID = '';
process.env.TWILIO_AUTH_TOKEN = '';
process.env.TWILIO_VERIFY_SERVICE_SID = '';
process.env.REDIS_URL = '';
process.env.RAZORPAY_KEY_ID = '';
process.env.RAZORPAY_KEY_SECRET = '';
process.env.RAZORPAY_WEBHOOK_SECRET = 'local-webhook-test';
process.env.REQUIRE_ONLINE_PAYMENTS = 'false';
const testUrl = process.env.TEST_DATABASE_URL;
if (testUrl && new URL(testUrl).pathname !== '/tamarin_test') {
  throw new Error('TEST_DATABASE_URL must target a dedicated tamarin_test database');
}
process.env.DATABASE_URL = testUrl ?? 'postgresql://test:test@127.0.0.1:55439/tamarin_test';
