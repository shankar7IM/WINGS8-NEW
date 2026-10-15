const { findOrderByEmailAndRef, getOrderByRef, createOrder } = require('../lib/db');
const { getKeyId, getKeySecret, isCredentialsConfigured } = require('../lib/razorpay');
const { netlifyAdapter } = require('../lib/netlify-adapter');

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed. Use GET.' });
  }

  const { orderRef, email } = req.query || {};

  if (!orderRef || typeof orderRef !== 'string') {
    return res.status(400).json({ ok: false, error: 'orderRef parameter is required.' });
  }

  const cleanRef = orderRef.trim();
  const cleanEmail = email && typeof email === 'string' ? email.toLowerCase().trim() : '';

  let order = null;
  if (cleanEmail) {
    order = await findOrderByEmailAndRef(cleanRef, cleanEmail);
  } else {
    order = await getOrderByRef(cleanRef);
  }

  // Cross-container serverless fallback: If order not found in ephemeral container storage,
  // query official Razorpay API using server credentials.
  if (!order && isCredentialsConfigured()) {
    try {
      const authHeader = 'Basic ' + Buffer.from(`${getKeyId()}:${getKeySecret()}`).toString('base64');
      const rzRes = await fetch('https://api.razorpay.com/v1/orders?count=25', {
        headers: { 'Authorization': authHeader }
      });
      if (rzRes.ok) {
        const data = await rzRes.json();
        const matched = data.items?.find((i) => {
          const notesRef = (i.notes?.order_ref || '').trim();
          const notesEmail = (i.notes?.customer_email || '').toLowerCase().trim();
          if (notesRef === cleanRef) {
            return !cleanEmail || notesEmail === cleanEmail;
          }
          if (i.id === cleanRef) {
            return !cleanEmail || notesEmail === cleanEmail;
          }
          return false;
        });

        if (matched) {
          order = await createOrder({
            orderRef: matched.notes?.order_ref || cleanRef,
            customer: {
              name: matched.notes?.customer_name || 'Customer',
              email: matched.notes?.customer_email || cleanEmail || '',
              phone: matched.notes?.customer_phone || '',
              region: matched.notes?.region || 'India'
            },
            items: [],
            totalInPaise: matched.amount,
            totalInINR: matched.amount / 100,
            currency: matched.currency || 'INR',
            razorpayOrderId: matched.id,
            isSimulated: false
          });
          if (matched.status === 'paid' || matched.amount_paid > 0) {
            order.status = 'paid';
          }
        }
      }
    } catch (err) {
      console.warn('[Order Status Serverless Recovery Failed]:', err.message);
    }
  }

  if (!order) {
    return res.status(404).json({
      ok: false,
      error: 'Order not found. Please verify the order reference and customer email.'
    });
  }

  // Return sanitized customer tracking view (do not expose internal cryptographic secrets)
  return res.status(200).json({
    ok: true,
    order: {
      orderRef: order.orderRef,
      status: order.status,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      customer: {
        name: order.customer?.name,
        city: order.customer?.city,
        region: order.customer?.region
      },
      items: order.items,
      pricing: order.pricing,
      payment: {
        status: order.status === 'paid' ? 'Paid & Verified' : order.status,
        paidAt: order.payment?.paidAt || null,
        method: order.payment?.method || 'Razorpay'
      },
      tracking: order.tracking,
      statusHistory: order.statusHistory
    }
  });
}

handler.handler = netlifyAdapter(handler);
module.exports = handler;
