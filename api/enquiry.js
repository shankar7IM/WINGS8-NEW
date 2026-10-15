const { createEnquiry, listEnquiries } = require('../lib/db');
const { netlifyAdapter } = require('../lib/netlify-adapter');

function validateEnquiryFields(values) {
  const errors = {};
  const clean = (v) => (typeof v === 'string' ? v.trim() : '');

  const name = clean(values.name);
  if (!name) errors.name = 'Enter your name.';

  const organisation = clean(values.organisation);
  if (!organisation) errors.organisation = 'Enter your organisation.';

  const email = clean(values.email);
  if (!email) errors.email = 'Enter your work email.';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Enter an email like name@company.com.';

  const region = clean(values.region);
  if (!region) errors.region = 'Choose a region.';

  return errors;
}

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-key');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Optional GET endpoint for admin monitoring
  if (req.method === 'GET') {
    const adminKey = req.headers['x-admin-key'] || (req.query && req.query.admin_key);
    const configuredKey = process.env.ADMIN_KEY || 'wings8-admin-secret-2026';
    if (!adminKey || adminKey !== configuredKey) {
      return res.status(401).json({ ok: false, error: 'Unauthorized.' });
    }
    const enquiries = listEnquiries();
    return res.status(200).json({ ok: true, count: enquiries.length, enquiries });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed. Use POST.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { name, organisation, email, phone, region, message } = body || {};

    const errors = validateEnquiryFields({ name, organisation, email, region, message });
    if (Object.keys(errors).length > 0) {
      return res.status(400).json({
        ok: false,
        error: 'Validation failed. Please correct the highlighted fields.',
        errors
      });
    }

    const enquiry = createEnquiry({
      name,
      organisation,
      email,
      phone,
      region,
      message
    });

    return res.status(200).json({
      ok: true,
      message: 'Distributor enquiry received successfully.',
      enquiryRef: enquiry.enquiryRef,
      enquiry: {
        enquiryRef: enquiry.enquiryRef,
        name: enquiry.name,
        organisation: enquiry.organisation,
        email: enquiry.email,
        phone: enquiry.phone,
        region: enquiry.region,
        createdAt: enquiry.createdAt
      }
    });
  } catch (err) {
    console.error('Error in /api/enquiry:', err.message);
    return res.status(500).json({
      ok: false,
      error: 'An internal error occurred while processing your enquiry. Please try again.'
    });
  }
}

handler.handler = netlifyAdapter(handler);
handler.validateEnquiryFields = validateEnquiryFields;
module.exports = handler;
