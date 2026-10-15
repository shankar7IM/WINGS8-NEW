process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const enquiryHandler = require('../api/enquiry');
const netlifyEnquiryHandler = require('../netlify/functions/enquiry');
const { createEnquiry, listEnquiries, generateEnquiryRef, __resetTestDb } = require('../lib/db');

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

test('POST /api/enquiry creates and persists an enquiry with W8-ENQ reference', async () => {
  __resetTestDb();

  const req = {
    method: 'POST',
    body: {
      name: 'Ramesh Kumar',
      organisation: 'Apex Distribution Ltd',
      email: 'ramesh@apextech.in',
      phone: '+91 98765 43210',
      region: 'Tamil Nadu',
      message: 'Looking for exclusive distribution rights across South India.'
    }
  };
  const res = createMockRes();

  await enquiryHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.ok, true);
  assert.ok(res.data.enquiryRef.startsWith('W8-ENQ-'));
  assert.equal(res.data.enquiry.name, 'Ramesh Kumar');
  assert.equal(res.data.enquiry.organisation, 'Apex Distribution Ltd');
  assert.equal(res.data.enquiry.email, 'ramesh@apextech.in');
  assert.equal(res.data.enquiry.phone, '+91 98765 43210');
  assert.equal(res.data.enquiry.region, 'Tamil Nadu');

  // Verify persistence
  const saved = listEnquiries();
  assert.ok(saved.length >= 1);
  const found = saved.find((e) => e.enquiryRef === res.data.enquiryRef);
  assert.ok(found);
  assert.equal(found.organisation, 'Apex Distribution Ltd');
  assert.equal(found.status, 'RECEIVED');
});

test('POST /api/enquiry validates required fields and returns 400 with specific errors', async () => {
  const req = {
    method: 'POST',
    body: {
      name: '',
      organisation: '   ',
      email: 'not-an-email',
      region: ''
    }
  };
  const res = createMockRes();

  await enquiryHandler(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.data.ok, false);
  assert.ok(res.data.errors.name);
  assert.ok(res.data.errors.organisation);
  assert.ok(res.data.errors.email);
  assert.ok(res.data.errors.region);
});

test('POST /api/enquiry succeeds with optional phone and message omitted', async () => {
  const req = {
    method: 'POST',
    body: {
      name: 'Sarah Connor',
      organisation: 'Cyberdyne Systems',
      email: 'sarah@cyberdyne.com',
      region: 'Europe'
    }
  };
  const res = createMockRes();

  await enquiryHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.ok, true);
  assert.ok(res.data.enquiryRef);
});

test('OPTIONS /api/enquiry returns CORS headers and status 200', async () => {
  const req = { method: 'OPTIONS' };
  const res = createMockRes();

  await enquiryHandler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.ok(res.headers['access-control-allow-methods'].includes('POST'));
});

test('Netlify function adapter handles POST /api/enquiry event', async () => {
  const event = {
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Ananya Sharma',
      organisation: 'Horizon Retailers',
      email: 'ananya@horizon.co.in',
      region: 'Karnataka'
    })
  };

  const netlifyRes = await netlifyEnquiryHandler.handler(event, {});

  assert.equal(netlifyRes.statusCode, 200);
  const parsed = JSON.parse(netlifyRes.body);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.enquiryRef.startsWith('W8-ENQ-'));
});
