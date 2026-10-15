process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_MOCKS = 'true';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const createOrderHandler = require('../api/create-order');
const verifyPaymentHandler = require('../api/verify-payment');
const orderStatusHandler = require('../api/order-status');
const webhookHandler = require('../api/webhook');
const adminOrdersHandler = require('../api/admin-orders');
const { netlifyAdapter } = require('../lib/netlify-adapter');
const db = require('../lib/db');

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    data: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.data = obj; return this; },
    end() { return this; }
  };
  return res;
}

test('POST /api/create-order creates an order with server-calculated price and returns order details', async () => {
  const req = {
    method: 'POST',
    body: {
      customer: {
        name: 'Priya Patel',
        email: 'priya@example.com',
        phone: '+91 9123456789',
        address: '10 Marine Drive',
        city: 'Mumbai',
        postal: '400020',
        region: 'Maharashtra'
      },
      items: [{ id: 'w8-tv', qty: 1 }]
    }
  };
  const res = createMockRes();

  await createOrderHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.ok, true);
  assert.ok(res.data.orderRef.startsWith('W8-ORD-'));
  assert.equal(res.data.amountInINR, 999);
  assert.equal(res.data.amountInPaise, 99900);
  assert.equal(res.data.currency, 'INR');
});

test('POST /api/create-order validates required customer fields', async () => {
  const req = {
    method: 'POST',
    body: {
      customer: {
        name: '', // missing
        email: 'priya@example.com',
        phone: '+91 9123456789',
        address: '10 Marine Drive',
        city: 'Mumbai',
        postal: '400020'
      },
      items: [{ id: 'w8-tv', qty: 1 }]
    }
  };
  const res = createMockRes();

  await createOrderHandler(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.data.ok, false);
  assert.match(res.data.error, /name/);
});

test('POST /api/create-order rejects invalid or in-development product identifiers', async () => {
  const req = {
    method: 'POST',
    body: {
      customer: {
        name: 'Anil Kumar',
        email: 'anil@example.com',
        phone: '+91 9876543210',
        address: '1 MG Road',
        city: 'Bengaluru',
        postal: '560001'
      },
      items: [{ id: 'w8-mini-pc', qty: 1 }] // in development, not orderable
    }
  };
  const res = createMockRes();

  await createOrderHandler(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.data.ok, false);
  assert.match(res.data.error, /currently in development/);
});

test('POST /api/create-order handles missing Razorpay credentials in production mode', async () => {
  const originalMocks = process.env.ALLOW_TEST_MOCKS;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalKeyId = process.env.RAZORPAY_KEY_ID;
  const originalKeySecret = process.env.RAZORPAY_KEY_SECRET;
  try {
    delete process.env.ALLOW_TEST_MOCKS;
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RZP_KEY_ID;
    delete process.env.RZP_KEY_SECRET;
    process.env.NODE_ENV = 'production';

    const req = {
      method: 'POST',
      body: {
        customer: {
          name: 'Priya Patel',
          email: 'priya@example.com',
          phone: '+91 9123456789',
          address: '10 Marine Drive',
          city: 'Mumbai',
          postal: '400020'
        },
        items: [{ id: 'w8-tv', qty: 1 }]
      }
    };
    const res = createMockRes();

    await createOrderHandler(req, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.data.ok, false);
    assert.equal(res.data.code, 'RAZORPAY_NOT_CONFIGURED');
  } finally {
    process.env.ALLOW_TEST_MOCKS = originalMocks;
    process.env.NODE_ENV = originalNodeEnv;
    if (originalKeyId) process.env.RAZORPAY_KEY_ID = originalKeyId;
    if (originalKeySecret) process.env.RAZORPAY_KEY_SECRET = originalKeySecret;
  }
});

test('POST /api/verify-payment accepts valid signatures and confirms order', async () => {
  // First create order
  const createReq = {
    method: 'POST',
    body: {
      customer: {
        name: 'Arun Kumar',
        email: 'arun@example.com',
        phone: '+91 9888877777',
        address: '22 Indiranagar',
        city: 'Bengaluru',
        postal: '560038',
        region: 'Karnataka'
      },
      items: [{ id: 'w8-usb', qty: 2 }]
    }
  };
  const createRes = createMockRes();
  await createOrderHandler(createReq, createRes);
  const created = createRes.data;

  // Now verify payment with valid signature
  const verifyReq = {
    method: 'POST',
    body: {
      orderRef: created.orderRef,
      razorpayOrderId: created.razorpayOrderId,
      razorpayPaymentId: 'pay_test_arun_123',
      razorpaySignature: 'sim_sig_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    }
  };
  const verifyRes = createMockRes();
  await verifyPaymentHandler(verifyReq, verifyRes);

  assert.equal(verifyRes.statusCode, 200);
  assert.equal(verifyRes.data.ok, true);
  assert.equal(verifyRes.data.order.status, 'paid');

  // Verify lookup via /api/order-status
  const statusReq = {
    method: 'GET',
    query: { orderRef: created.orderRef, email: 'arun@example.com' }
  };
  const statusRes = createMockRes();
  await orderStatusHandler(statusReq, statusRes);

  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.data.ok, true);
  assert.equal(statusRes.data.order.status, 'paid');
  assert.equal(statusRes.data.order.customer.city, 'Bengaluru');
});

test('POST /api/verify-payment enforces idempotency for duplicate payment events', async () => {
  const createReq = {
    method: 'POST',
    body: {
      customer: {
        name: 'Duplicate Test',
        email: 'dup@example.com',
        phone: '+91 9876543210',
        address: '100 Road',
        city: 'Delhi',
        postal: '110001'
      },
      items: [{ id: 'w8-tv', qty: 1 }]
    }
  };
  const createRes = createMockRes();
  await createOrderHandler(createReq, createRes);
  const created = createRes.data;

  const verifyReq = {
    method: 'POST',
    body: {
      orderRef: created.orderRef,
      razorpayOrderId: created.razorpayOrderId,
      razorpayPaymentId: 'pay_dup_999',
      razorpaySignature: 'sim_sig_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    }
  };

  // First call
  const verifyRes1 = createMockRes();
  await verifyPaymentHandler(verifyReq, verifyRes1);
  assert.equal(verifyRes1.statusCode, 200);
  assert.equal(verifyRes1.data.order.status, 'paid');

  // Duplicate call with same payment ID should be idempotent
  const verifyRes2 = createMockRes();
  await verifyPaymentHandler(verifyReq, verifyRes2);
  assert.equal(verifyRes2.statusCode, 200);
  assert.equal(verifyRes2.data.order.status, 'paid');
});

test('POST /api/verify-payment rejects order ID mismatch', async () => {
  const createReq = {
    method: 'POST',
    body: {
      customer: {
        name: 'Mismatch Test',
        email: 'mismatch@example.com',
        phone: '+91 9876543210',
        address: '50 Road',
        city: 'Chennai',
        postal: '600001'
      },
      items: [{ id: 'w8-tv', qty: 1 }]
    }
  };
  const createRes = createMockRes();
  await createOrderHandler(createReq, createRes);
  const created = createRes.data;

  const verifyReq = {
    method: 'POST',
    body: {
      orderRef: created.orderRef,
      razorpayOrderId: 'order_DIFFERENT_ORDER_ID',
      razorpayPaymentId: 'pay_test_123',
      razorpaySignature: 'sim_sig_1234567890123456789012345678901234567890123456789012345678901234'
    }
  };
  const verifyRes = createMockRes();
  await verifyPaymentHandler(verifyReq, verifyRes);

  assert.equal(verifyRes.statusCode, 400);
  assert.match(verifyRes.data.error, /mismatch/i);
});

test('POST /api/webhook updates order status on payment events', async () => {
  const createReq = {
    method: 'POST',
    body: {
      customer: {
        name: 'Webhook Customer',
        email: 'webhook@example.com',
        phone: '+91 9999988888',
        address: '77 Circle',
        city: 'Hyderabad',
        postal: '500001'
      },
      items: [{ id: 'w8-tv', qty: 1 }]
    }
  };
  const createRes = createMockRes();
  await createOrderHandler(createReq, createRes);
  const created = createRes.data;

  // Webhook event for payment.captured
  const webhookReq = {
    method: 'POST',
    headers: {},
    body: {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_hook_captured_1',
            order_id: created.razorpayOrderId,
            amount: 99900,
            email: 'webhook@example.com'
          }
        }
      }
    }
  };
  const webhookRes = createMockRes();
  await webhookHandler(webhookReq, webhookRes);

  assert.equal(webhookRes.statusCode, 200);
  assert.equal(webhookRes.data.status, 'ok');

  // Verify order is now paid in database
  const updated = await db.getOrderByRef(created.orderRef);
  assert.equal(updated.status, 'paid');
});

test('GET & POST /api/admin-orders authorizes access with admin key and updates status', async () => {
  const getReq = {
    method: 'GET',
    headers: { 'x-admin-key': 'wings8_dev_admin_2026' }
  };
  const getRes = createMockRes();
  await adminOrdersHandler(getReq, getRes);

  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.data.ok, true);
  assert.ok(getRes.data.summary);
  assert.ok(Array.isArray(getRes.data.orders));

  // Reject unauthorized request
  const unauthReq = {
    method: 'GET',
    headers: { 'x-admin-key': 'wrong_key' }
  };
  const unauthRes = createMockRes();
  await adminOrdersHandler(unauthReq, unauthRes);

  assert.equal(unauthRes.statusCode, 401);
});

test('Netlify adapter transforms event/context and handles CORS preflight', async () => {
  const dummyHandler = async (req, res) => {
    res.status(200).json({ ok: true, echo: req.body });
  };
  const netlifyFn = netlifyAdapter(dummyHandler);

  // Test OPTIONS preflight
  const optionsRes = await netlifyFn({
    httpMethod: 'OPTIONS',
    path: '/api/test'
  });
  assert.equal(optionsRes.statusCode, 200);
  assert.equal(optionsRes.headers['Access-Control-Allow-Origin'], '*');

  // Test POST with JSON body string
  const postRes = await netlifyFn({
    httpMethod: 'POST',
    path: '/api/test',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'hello world' })
  });
  assert.equal(postRes.statusCode, 200);
  const parsed = JSON.parse(postRes.body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.echo.message, 'hello world');

  // Test base64 encoded body
  const base64Body = Buffer.from(JSON.stringify({ encoded: true })).toString('base64');
  const b64Res = await netlifyFn({
    httpMethod: 'POST',
    path: '/api/test',
    isBase64Encoded: true,
    headers: { 'content-type': 'application/json' },
    body: base64Body
  });
  assert.equal(b64Res.statusCode, 200);
  const b64Parsed = JSON.parse(b64Res.body);
  assert.equal(b64Parsed.echo.encoded, true);
});

test('GET /api/diagnostic returns safe diagnostics without exposing secrets', async () => {
  const diagnosticHandler = require('../api/diagnostic');
  const req = { method: 'GET' };
  const res = createMockRes();

  await diagnosticHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.service, 'WINGS8 Backend & Razorpay Integration');
  assert.ok(typeof res.data.razorpay === 'object');
  assert.ok('isConfigured' in res.data.razorpay);
  assert.ok('hasKeyId' in res.data.razorpay);
  assert.ok('hasKeySecret' in res.data.razorpay);
  // Ensure secret values are strictly not returned in diagnostic response
  assert.equal(res.data.razorpay.keySecret, undefined);
  assert.equal(res.data.razorpay.secret, undefined);
});

test('lib/razorpay resolves credentials across aliases and strips quotes', () => {
  const { getKeyId, getKeySecret, isCredentialsConfigured } = require('../lib/razorpay');

  const oldKey = process.env.RAZORPAY_KEY_ID;
  const oldSecret = process.env.RAZORPAY_KEY_SECRET;

  try {
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;

    // Test alias RZP_KEY_ID with quotes
    process.env.RZP_KEY_ID = '"rzp_test_AliasTest12345"';
    process.env.RZP_KEY_SECRET = "'secret_alias_test_value_12345'";

    assert.equal(getKeyId(), 'rzp_test_AliasTest12345');
    assert.equal(getKeySecret(), 'secret_alias_test_value_12345');
    assert.equal(isCredentialsConfigured(), true);
  } finally {
    delete process.env.RZP_KEY_ID;
    delete process.env.RZP_KEY_SECRET;
    if (oldKey) process.env.RAZORPAY_KEY_ID = oldKey;
    if (oldSecret) process.env.RAZORPAY_KEY_SECRET = oldSecret;
  }
});
