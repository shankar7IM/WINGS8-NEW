const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Razorpay API Integration and Cryptographic Verification Helpers.
 * Handles official order creation, payment signature verification, and webhook signatures.
 */

// Safe local env loader for development and serverless runtimes
function loadLocalEnv() {
  try {
    const envFiles = ['.env.local', '.env'];
    for (const file of envFiles) {
      const fullPath = path.join(__dirname, '..', file);
      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf8');
        content.split('\n').forEach((line) => {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) {
            const eqIdx = trimmed.indexOf('=');
            if (eqIdx !== -1) {
              const key = trimmed.slice(0, eqIdx).trim();
              let val = trimmed.slice(eqIdx + 1).trim();
              if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
              }
              if (!process.env[key]) {
                process.env[key] = val;
              }
            }
          }
        });
      }
    }
  } catch {}
}

if (process.env.NODE_ENV !== 'test') {
  loadLocalEnv();
}

function cleanVal(v) {
  if (!v || typeof v !== 'string') return '';
  return v.trim().replace(/^["']|["']$/g, '').trim();
}

function findEnvVar(possibleNames) {
  // 1. Direct exact match
  for (const name of possibleNames) {
    if (process.env[name]) {
      const cleaned = cleanVal(process.env[name]);
      if (cleaned) return cleaned;
    }
  }
  // 2. Case-insensitive / normalized search across all process.env keys
  const envKeys = Object.keys(process.env);
  for (const name of possibleNames) {
    const target = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
    for (const key of envKeys) {
      const normalizedKey = key.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (normalizedKey === target) {
        const cleaned = cleanVal(process.env[key]);
        if (cleaned) return cleaned;
      }
    }
  }
  return '';
}

function getKeyId() {
  // 1. Standard environment variable names and aliases
  const fromStandard = findEnvVar([
    'RAZORPAY_KEY_ID',
    'RZP_KEY_ID',
    'RAZORPAY_KEY',
    'RZP_KEY',
    'KEY_ID',
    'key_id',
    'VITE_RAZORPAY_KEY_ID',
    'NEXT_PUBLIC_RAZORPAY_KEY_ID',
    'RAZORPAY_TEST_KEY_ID',
    'RAZORPAY_TEST_KEY',
    'REACT_APP_RAZORPAY_KEY_ID'
  ]);
  if (fromStandard && (fromStandard.startsWith('rzp_test_') || fromStandard.startsWith('rzp_live_'))) {
    return fromStandard;
  }

  // 2. Configuration mismatch check: Did the user enter the Key ID as the variable NAME in Netlify?
  for (const envKey of Object.keys(process.env)) {
    const cleanKey = cleanVal(envKey);
    if (cleanKey.startsWith('rzp_test_') || cleanKey.startsWith('rzp_live_')) {
      return cleanKey;
    }
  }

  // 3. Did any environment variable value contain a valid Razorpay key ID?
  for (const envKey of Object.keys(process.env)) {
    const val = cleanVal(process.env[envKey]);
    if (val.startsWith('rzp_test_') || val.startsWith('rzp_live_')) {
      return val;
    }
  }

  return fromStandard || '';
}

function getKeySecret() {
  // 1. Standard environment variable names and aliases
  const fromStandard = findEnvVar([
    'RAZORPAY_KEY_SECRET',
    'RAZORPAY_SECRET',
    'RZP_KEY_SECRET',
    'RZP_SECRET',
    'RAZORPAY_SECRET_KEY',
    'RAZORPAY_TEST_KEY_SECRET',
    'RAZORPAY_TEST_SECRET',
    'KEY_SECRET',
    'key_secret',
    'SECRET',
    'secret'
  ]);
  if (fromStandard && fromStandard.length >= 8 && !fromStandard.startsWith('rzp_')) {
    return fromStandard;
  }

  // 2. Did the user set Key ID as the variable name, and its value as the secret?
  for (const envKey of Object.keys(process.env)) {
    const cleanKey = cleanVal(envKey);
    if (cleanKey.startsWith('rzp_test_') || cleanKey.startsWith('rzp_live_')) {
      const val = cleanVal(process.env[envKey]);
      if (val && val.length >= 8 && !val.startsWith('rzp_')) {
        return val;
      }
    }
  }

  // 3. Did the user enter the secret as an environment variable NAME (20-32 character alphanumeric)?
  for (const envKey of Object.keys(process.env)) {
    const cleanKey = cleanVal(envKey);
    if (/^[A-Za-z0-9]{20,32}$/.test(cleanKey) &&
        !cleanKey.startsWith('rzp_') &&
        !cleanKey.startsWith('AWS_') &&
        !cleanKey.startsWith('LAMBDA_') &&
        !cleanKey.startsWith('LANG') &&
        !cleanKey.startsWith('NODE_') &&
        !cleanKey.startsWith('PORT') &&
        !cleanKey.startsWith('PATH')) {
      return cleanKey;
    }
  }

  return fromStandard || '';
}

function getWebhookSecret() {
  return findEnvVar([
    'RAZORPAY_WEBHOOK_SECRET',
    'RZP_WEBHOOK_SECRET',
    'WEBHOOK_SECRET'
  ]);
}

function isCredentialsConfigured() {
  const keyId = getKeyId();
  const keySecret = getKeySecret();

  if (!keyId || !keySecret) return false;
  if (keyId.toLowerCase().includes('placeholder') || keySecret.toLowerCase().includes('placeholder')) return false;
  if (keyId.startsWith('YOUR_') || keySecret.startsWith('YOUR_')) return false;
  if (!keyId.startsWith('rzp_test_') && !keyId.startsWith('rzp_live_')) return false;
  if (keySecret.length < 8) return false;

  return true;
}

/**
 * Provides safe diagnostic information about Razorpay configuration without leaking secret values.
 * @returns {object}
 */
function getRazorpayConfigStatus() {
  const keyId = getKeyId();
  const keySecret = getKeySecret();
  const configured = isCredentialsConfigured();

  return {
    isConfigured: configured,
    mode: keyId.startsWith('rzp_live_') ? 'live' : (keyId.startsWith('rzp_test_') ? 'test' : 'unconfigured'),
    hasKeyId: Boolean(keyId),
    keyIdPreview: keyId ? `${keyId.substring(0, 10)}...` : null,
    hasKeySecret: Boolean(keySecret),
    keySecretLength: keySecret ? keySecret.length : 0,
    hasWebhookSecret: Boolean(getWebhookSecret())
  };
}

/**
 * Creates a Razorpay order via the official API endpoint.
 * Strictly verifies credentials and never simulates payments in production.
 * @param {object} params
 * @param {number} params.amountInPaise
 * @param {string} [params.currency='INR']
 * @param {string} params.receipt
 * @param {object} [params.notes={}]
 * @returns {Promise<{ id: string, amount: number, currency: string, receipt: string, status: string, is_simulated?: boolean }>}
 */
async function createRazorpayOrder({ amountInPaise, currency = 'INR', receipt, notes = {} }) {
  const keyId = getKeyId();
  const keySecret = getKeySecret();

  // If active Razorpay API credentials are configured, call the official Razorpay endpoint
  if (isCredentialsConfigured()) {
    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify({
        amount: Math.round(amountInPaise),
        currency: currency.toUpperCase(),
        receipt: receipt.slice(0, 40),
        notes
      })
    });

    if (!response.ok) {
      const errBody = await response.text();
      let errJson;
      try { errJson = JSON.parse(errBody); } catch {}
      const errMsg = errJson?.error?.description || `Razorpay order creation failed with HTTP ${response.status}: ${errBody}`;
      throw new Error(errMsg);
    }

    const orderData = await response.json();
    return {
      id: orderData.id,
      amount: orderData.amount,
      currency: orderData.currency,
      receipt: orderData.receipt,
      status: orderData.status,
      created_at: orderData.created_at,
      is_simulated: false
    };
  }

  // If in automated test runner (NODE_ENV === 'test' or explicit mock request in test suite), provide mock order for offline assertions
  if (process.env.NODE_ENV === 'test' || process.env.ALLOW_TEST_MOCKS === 'true') {
    const mockOrderId = `order_${crypto.randomBytes(8).toString('hex')}`;
    return {
      id: mockOrderId,
      amount: Math.round(amountInPaise),
      currency: currency.toUpperCase(),
      receipt: receipt.slice(0, 40),
      status: 'created',
      is_simulated: true,
      created_at: Math.floor(Date.now() / 1000)
    };
  }

  // In live or production environment without configured credentials, fail fast with explicit diagnostic error
  throw new Error(
    'Razorpay API credentials are not configured on the server. ' +
    'Please configure RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in the Netlify site settings > Environment variables.'
  );
}

/**
 * Verifies the Razorpay payment signature returned after checkout.
 * Algorithm: HMAC-SHA256(order_id + "|" + payment_id, key_secret)
 * @param {object} params
 * @param {string} params.razorpayOrderId
 * @param {string} params.razorpayPaymentId
 * @param {string} params.razorpaySignature
 * @param {string} [params.secret]
 * @returns {boolean}
 */
function verifyPaymentSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature, secret }) {
  const keySecret = (secret || getKeySecret()).trim();
  if (!keySecret) {
    throw new Error('Razorpay Key Secret is required for payment verification.');
  }
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return false;
  }

  const payload = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expectedSignature = crypto
    .createHmac('sha256', keySecret)
    .update(payload)
    .digest('hex');

  // Use timingSafeEqual to avoid timing attack vulnerabilities
  try {
    const a = Buffer.from(expectedSignature, 'utf8');
    const b = Buffer.from(razorpaySignature, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Verifies Razorpay Webhook signature using x-razorpay-signature header.
 * Algorithm: HMAC-SHA256(rawRequestBody, webhookSecret)
 * @param {object} params
 * @param {string|Buffer} params.rawBody
 * @param {string} params.signature
 * @param {string} [params.secret]
 * @returns {boolean}
 */
function verifyWebhookSignature({ rawBody, signature, secret }) {
  const webhookSecret = (secret || getWebhookSecret()).trim();
  if (!webhookSecret) {
    throw new Error('Razorpay Webhook Secret is required for webhook signature verification.');
  }
  if (!rawBody || !signature) {
    return false;
  }

  const bodyString = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expectedSignature = crypto
    .createHmac('sha256', webhookSecret)
    .update(bodyString)
    .digest('hex');

  try {
    const a = Buffer.from(expectedSignature, 'utf8');
    const b = Buffer.from(signature, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

module.exports = {
  getKeyId,
  getKeySecret,
  getWebhookSecret,
  isCredentialsConfigured,
  getRazorpayConfigStatus,
  createRazorpayOrder,
  verifyPaymentSignature,
  verifyWebhookSignature
};
