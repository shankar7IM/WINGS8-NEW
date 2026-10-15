const { getRazorpayConfigStatus } = require('../lib/razorpay');
const { getDbStatus } = require('../lib/db');
const { netlifyAdapter } = require('../lib/netlify-adapter');

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed. Use GET.' });
  }

  // Safe configuration status without leaking secret values
  const razorpay = getRazorpayConfigStatus();
  const db = getDbStatus();

  // Audit environment keys related to Razorpay and payment credentials (names and presence only)
  const envAudits = Object.keys(process.env)
    .filter((k) => /razor|rzp|pay|order|secret|key/i.test(k) && !/npm|node/i.test(k))
    .map((k) => ({
      name: k,
      exists: Boolean(process.env[k]),
      length: process.env[k] ? process.env[k].length : 0
    }));

  const customKeys = Object.keys(process.env)
    .filter((k) => !k.startsWith('AWS_') && !k.startsWith('LAMBDA_') && !k.startsWith('_') && !k.startsWith('npm_') && !k.startsWith('NODE_') && !k.startsWith('PATH') && !k.startsWith('LD_') && !k.startsWith('LANG'))
    .map((k) => ({
      name: k,
      hasValue: Boolean(process.env[k]),
      length: process.env[k] ? process.env[k].length : 0
    }));

  return res.status(200).json({
    ok: true,
    service: 'WINGS8 Backend & Razorpay Integration',
    version: '2.2.0',
    platform: process.env.NETLIFY ? 'Netlify Functions' : (process.env.AWS_LAMBDA_FUNCTION_NAME ? 'AWS Lambda' : 'Node.js'),
    timestamp: new Date().toISOString(),
    razorpay,
    database: db,
    envAudit: envAudits,
    customKeys
  });
}

handler.handler = netlifyAdapter(handler);
module.exports = handler;
