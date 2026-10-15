const { verifyPaymentSignature, getKeyId, getKeySecret, isCredentialsConfigured } = require('../lib/razorpay');
const { getOrderByRef, recordVerifiedPayment, createOrder } = require('../lib/db');
const { netlifyAdapter } = require('../lib/netlify-adapter');

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed. Use POST.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { orderRef, razorpayOrderId, razorpayPaymentId, razorpaySignature, paymentDetails } = body || {};

    if (!orderRef || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return res.status(400).json({
        ok: false,
        error: 'Missing required payment verification parameters (orderRef, razorpayOrderId, razorpayPaymentId, razorpaySignature).'
      });
    }

    let order = await getOrderByRef(orderRef);

    // Ephemeral serverless container recovery: If order was created on a different Lambda instance,
    // fetch verified details directly from Razorpay official API using server credentials.
    if (!order && !razorpayOrderId.startsWith('order_sim_') && isCredentialsConfigured()) {
      try {
        const authHeader = 'Basic ' + Buffer.from(`${getKeyId()}:${getKeySecret()}`).toString('base64');
        const rzRes = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`, {
          headers: { 'Authorization': authHeader }
        });
        if (rzRes.ok) {
          const rzOrder = await rzRes.json();
          order = await createOrder({
            orderRef,
            customer: {
              name: rzOrder.notes?.customer_name || 'Customer',
              email: rzOrder.notes?.customer_email || '',
              phone: rzOrder.notes?.customer_phone || '',
              region: rzOrder.notes?.region || 'India'
            },
            items: [],
            totalInPaise: rzOrder.amount,
            totalInINR: rzOrder.amount / 100,
            currency: rzOrder.currency || 'INR',
            razorpayOrderId: rzOrder.id,
            isSimulated: false
          });
        }
      } catch (fetchErr) {
        console.warn('[Serverless Order Recovery Failed]:', fetchErr.message);
      }
    }

    if (!order) {
      return res.status(404).json({ ok: false, error: `Order not found with reference: ${orderRef}` });
    }

    // Verify order ID matches
    if (order.payment?.razorpayOrderId !== razorpayOrderId) {
      return res.status(400).json({ ok: false, error: 'Razorpay order ID mismatch with stored order.' });
    }

    // Verify cryptographic signature
    let isValid = false;
    if (order.payment?.isSimulated) {
      if (process.env.NODE_ENV === 'test') {
        isValid = Boolean(razorpaySignature && (razorpaySignature.startsWith('sim_sig_') || razorpaySignature.length === 64));
      } else {
        return res.status(400).json({
          ok: false,
          error: 'Simulated orders cannot be verified in live production environment.'
        });
      }
    } else {
      isValid = verifyPaymentSignature({
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature
      });
    }

    if (!isValid) {
      return res.status(400).json({
        ok: false,
        error: 'Payment signature verification failed. Potential payment tampering detected.'
      });
    }

    // Record verified payment in database
    const updatedOrder = await recordVerifiedPayment({
      orderRef,
      razorpayPaymentId,
      razorpaySignature,
      paymentDetails: paymentDetails || {}
    });

    return res.status(200).json({
      ok: true,
      message: 'Payment verified and order confirmed successfully.',
      order: {
        orderRef: updatedOrder.orderRef,
        status: updatedOrder.status,
        createdAt: updatedOrder.createdAt,
        customer: updatedOrder.customer,
        items: updatedOrder.items,
        pricing: updatedOrder.pricing,
        payment: {
          gateway: 'razorpay',
          razorpayPaymentId: updatedOrder.payment?.razorpayPaymentId,
          paidAt: updatedOrder.payment?.paidAt
        },
        tracking: updatedOrder.tracking
      }
    });
  } catch (err) {
    console.error('Error in /api/verify-payment:', err.message);
    return res.status(500).json({
      ok: false,
      error: err.message || 'Payment verification failed.'
    });
  }
}

handler.handler = netlifyAdapter(handler);
module.exports = handler;
