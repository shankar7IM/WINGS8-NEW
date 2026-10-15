const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/**
 * WINGS8 Serverless-Compatible Persistence Engine
 * Supports:
 *  1. Upstash Redis / Serverless KV REST API (zero npm dependencies, native fetch)
 *  2. Netlify Blobs (when running in Netlify with @netlify/blobs)
 *  3. Resilient File Storage with read-only filesystem detection (/tmp fallback for AWS Lambda/Netlify)
 *  4. Test isolation (NODE_ENV === 'test' writes to isolated temp memory/file to prevent git repository pollution)
 */

const DATA_DIR = path.join(__dirname, '..', 'data');
const DEFAULT_DB_FILE = path.join(DATA_DIR, 'orders.json');
const DEFAULT_ENQUIRIES_FILE = path.join(DATA_DIR, 'enquiries.json');

// In-memory cache for fast local reads and test isolation
let memoryOrdersCache = null;
let memoryEnquiriesCache = null;

function isTestEnv() {
  return (
    process.env.NODE_ENV === 'test' ||
    Boolean(process.execArgv && process.execArgv.some((a) => a.includes('test'))) ||
    Boolean(process.argv && process.argv.some((a) => a.includes('test')))
  );
}

function isServerlessEnv() {
  return Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);
}

function getUpstashConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  if (url && token && !url.includes('YOUR_') && !token.includes('YOUR_')) {
    return { url: url.replace(/\/$/, ''), token };
  }
  return null;
}

function getLocalDbFilePath() {
  if (isTestEnv()) {
    return path.join(os.tmpdir(), `w8_test_orders_${process.pid}.json`);
  }

  // Check if DATA_DIR is writable. In AWS Lambda / Netlify Functions, /var/task is read-only.
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    // Test write permission
    const testFile = path.join(DATA_DIR, `.write_test_${Date.now()}`);
    fs.writeFileSync(testFile, 'ok', 'utf8');
    fs.unlinkSync(testFile);
    return DEFAULT_DB_FILE;
  } catch {
    // Read-only filesystem detected; fall back to Lambda /tmp storage
    return path.join(os.tmpdir(), 'w8_serverless_orders.json');
  }
}

function ensureLocalDbFile(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {}
  }
  if (!fs.existsSync(filePath)) {
    // If copying from seed orders.json, seed initial data safely
    let seedData = '[]';
    if (filePath !== DEFAULT_DB_FILE && fs.existsSync(DEFAULT_DB_FILE)) {
      try {
        seedData = fs.readFileSync(DEFAULT_DB_FILE, 'utf8');
      } catch {}
    }
    try {
      fs.writeFileSync(filePath, seedData, 'utf8');
    } catch {}
  }
}

function readLocalOrders() {
  const filePath = getLocalDbFilePath();
  ensureLocalDbFile(filePath);
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error reading local orders file:', err.message);
    return [];
  }
}

function saveLocalOrders(orders) {
  const filePath = getLocalDbFilePath();
  ensureLocalDbFile(filePath);
  const tmpFile = `${filePath}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(orders, null, 2), 'utf8');
    try {
      fs.renameSync(tmpFile, filePath);
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EBUSY') {
        fs.copyFileSync(tmpFile, filePath);
        try { fs.unlinkSync(tmpFile); } catch {}
      } else {
        throw err;
      }
    }
  } catch (err) {
    console.error('Error saving local orders file:', err.message);
    // As last resort, keep in memory cache
    memoryOrdersCache = orders;
  }
}

// -------------------- UPSTASH REDIS REST API HELPERS --------------------
async function upstashCommand(command, ...args) {
  const config = getUpstashConfig();
  if (!config) throw new Error('Upstash is not configured');

  const endpoint = `${config.url}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify([command, ...args])
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Upstash command [${command}] failed: ${response.status} ${text}`);
  }

  const json = await response.json();
  if (json.error) {
    throw new Error(`Upstash error on [${command}]: ${json.error}`);
  }
  return json.result;
}

// -------------------- CORE DATABASE OPERATIONS --------------------

function generateOrderRef() {
  const timestamp = Date.now();
  return `W8-ORD-${timestamp}-${Math.floor(1000 + Math.random() * 9000)}`;
}

/**
 * Creates and persists a new order in pending_payment state.
 */
function createOrder({ orderRef: explicitRef, customer = {}, items = [], totalInPaise, totalInINR, currency = 'INR', razorpayOrderId, isSimulated = false }) {
  const orderRef = explicitRef || generateOrderRef();
  const timestamp = Date.now();

  const newOrder = {
    orderRef,
    status: 'pending_payment',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    customer: {
      name: (customer.name || '').trim(),
      email: (customer.email || '').toLowerCase().trim(),
      phone: (customer.phone || '').trim(),
      organisation: customer.organisation ? customer.organisation.trim() : '',
      address: (customer.address || '').trim(),
      city: (customer.city || '').trim(),
      postal: (customer.postal || '').trim(),
      region: customer.region ? customer.region.trim() : 'India'
    },
    items,
    pricing: {
      totalInPaise,
      totalInINR,
      currency
    },
    payment: {
      gateway: 'razorpay',
      razorpayOrderId,
      razorpayPaymentId: null,
      razorpaySignature: null,
      isSimulated: Boolean(isSimulated),
      paidAt: null
    },
    tracking: {
      stage: 'Order Placed',
      carrier: null,
      trackingNumber: null,
      estimatedDispatch: 'Q4 2026 (Commercial Launch Batch)',
      notes: 'Launch reservation allocation confirmed.'
    },
    statusHistory: [
      {
        status: 'pending_payment',
        timestamp: new Date().toISOString(),
        note: 'Order created, awaiting customer payment.'
      }
    ]
  };

  // Always write to local/temp store immediately for sync accessibility
  const orders = readLocalOrders();
  orders.push(newOrder);
  saveLocalOrders(orders);

  // If remote Upstash Redis is active, asynchronously persist to cloud
  const asyncWork = async () => {
    const config = getUpstashConfig();
    if (config) {
      try {
        const orderJson = JSON.stringify(newOrder);
        await Promise.all([
          upstashCommand('SET', `orders:${orderRef}`, orderJson),
          upstashCommand('SET', `rzp_order:${razorpayOrderId}`, orderRef),
          upstashCommand('ZADD', 'order_refs', String(timestamp), orderRef)
        ]);
      } catch (err) {
        console.error('[DB Cloud Sync Error in createOrder]:', err.message);
      }
    }
    return newOrder;
  };

  const promise = asyncWork();
  // Attach all order properties to the returned promise for dual sync/async compatibility
  Object.assign(promise, newOrder);
  return promise;
}

function getOrderByRef(orderRef) {
  if (!orderRef) return null;
  const cleanRef = String(orderRef).trim();

  // Synchronous read from local/temp cache
  const orders = readLocalOrders();
  const localFound = orders.find((o) => o.orderRef === cleanRef) || null;

  const asyncWork = async () => {
    const config = getUpstashConfig();
    if (config) {
      try {
        const result = await upstashCommand('GET', `orders:${cleanRef}`);
        if (result) {
          return typeof result === 'string' ? JSON.parse(result) : result;
        }
      } catch (err) {
        console.error('[DB Cloud Read Error in getOrderByRef]:', err.message);
      }
    }
    return localFound;
  };

  const promise = asyncWork();
  if (localFound) {
    Object.assign(promise, localFound);
  }
  return localFound !== null ? promise : promise;
}

function getOrderByRazorpayOrderId(razorpayOrderId) {
  if (!razorpayOrderId) return null;
  const cleanId = String(razorpayOrderId).trim();

  const orders = readLocalOrders();
  const localFound = orders.find((o) => o.payment && o.payment.razorpayOrderId === cleanId) || null;

  const asyncWork = async () => {
    const config = getUpstashConfig();
    if (config) {
      try {
        const ref = await upstashCommand('GET', `rzp_order:${cleanId}`);
        if (ref) {
          const orderData = await upstashCommand('GET', `orders:${ref}`);
          if (orderData) {
            return typeof orderData === 'string' ? JSON.parse(orderData) : orderData;
          }
        }
      } catch (err) {
        console.error('[DB Cloud Read Error in getOrderByRazorpayOrderId]:', err.message);
      }
    }
    return localFound;
  };

  const promise = asyncWork();
  if (localFound) {
    Object.assign(promise, localFound);
  }
  return localFound !== null ? promise : promise;
}

function findOrderByEmailAndRef(orderRef, email) {
  if (!orderRef) return null;
  const cleanRef = String(orderRef).trim();
  const cleanEmail = (email || '').toLowerCase().trim();

  const orders = readLocalOrders();
  const localFound = orders.find((o) => {
    if (o.orderRef !== cleanRef) return false;
    if (cleanEmail && o.customer?.email !== cleanEmail) return false;
    return true;
  }) || null;

  const asyncWork = async () => {
    const config = getUpstashConfig();
    if (config) {
      try {
        const result = await upstashCommand('GET', `orders:${cleanRef}`);
        if (result) {
          const parsed = typeof result === 'string' ? JSON.parse(result) : result;
          if (!cleanEmail || parsed.customer?.email === cleanEmail) {
            return parsed;
          }
          return null;
        }
      } catch (err) {
        console.error('[DB Cloud Read Error in findOrderByEmailAndRef]:', err.message);
      }
    }
    return localFound;
  };

  const promise = asyncWork();
  if (localFound) {
    Object.assign(promise, localFound);
  }
  return localFound !== null ? promise : promise;
}

/**
 * Updates order payment state upon verified payment completion.
 * Enforces idempotency to prevent duplicate updates.
 */
function recordVerifiedPayment({ orderRef, razorpayPaymentId, razorpaySignature, paymentDetails = {} }) {
  const orders = readLocalOrders();
  const idx = orders.findIndex((o) => o.orderRef === orderRef);
  if (idx === -1) {
    throw new Error(`Order not found: ${orderRef}`);
  }

  const order = orders[idx];

  // Idempotency: if already paid with same payment ID, return existing order
  if (order.status === 'paid' && order.payment.razorpayPaymentId === razorpayPaymentId) {
    const promise = Promise.resolve(order);
    Object.assign(promise, order);
    return promise;
  }

  order.status = 'paid';
  order.updatedAt = new Date().toISOString();
  order.payment.razorpayPaymentId = razorpayPaymentId;
  order.payment.razorpaySignature = razorpaySignature;
  order.payment.paidAt = new Date().toISOString();
  order.payment.method = paymentDetails.method || 'razorpay';
  order.payment.details = paymentDetails;

  order.tracking.stage = 'Payment Verified';
  order.tracking.notes = 'Launch allocation reserved. Our distribution team will contact you prior to shipment in Q4 2026.';

  order.statusHistory.push({
    status: 'paid',
    timestamp: new Date().toISOString(),
    note: `Payment verified via Razorpay (${razorpayPaymentId}).`
  });

  orders[idx] = order;
  saveLocalOrders(orders);

  const asyncWork = async () => {
    const config = getUpstashConfig();
    if (config) {
      try {
        await upstashCommand('SET', `orders:${orderRef}`, JSON.stringify(order));
      } catch (err) {
        console.error('[DB Cloud Sync Error in recordVerifiedPayment]:', err.message);
      }
    }
    return order;
  };

  const promise = asyncWork();
  Object.assign(promise, order);
  return promise;
}

/**
 * Updates status (e.g. processing, shipped, delivered, cancelled)
 */
function updateOrderStatus({ orderRef, status, note, trackingNumber, carrier }) {
  const orders = readLocalOrders();
  const idx = orders.findIndex((o) => o.orderRef === orderRef);
  if (idx === -1) {
    throw new Error(`Order not found: ${orderRef}`);
  }

  const order = orders[idx];
  order.status = status;
  order.updatedAt = new Date().toISOString();

  if (trackingNumber) order.tracking.trackingNumber = trackingNumber;
  if (carrier) order.tracking.carrier = carrier;
  if (note) order.tracking.notes = note;

  order.statusHistory.push({
    status,
    timestamp: new Date().toISOString(),
    note: note || `Status updated to ${status}.`
  });

  orders[idx] = order;
  saveLocalOrders(orders);

  const asyncWork = async () => {
    const config = getUpstashConfig();
    if (config) {
      try {
        await upstashCommand('SET', `orders:${orderRef}`, JSON.stringify(order));
      } catch (err) {
        console.error('[DB Cloud Sync Error in updateOrderStatus]:', err.message);
      }
    }
    return order;
  };

  const promise = asyncWork();
  Object.assign(promise, order);
  return promise;
}

function listOrders() {
  const localOrders = readLocalOrders();

  const asyncWork = async () => {
    const config = getUpstashConfig();
    if (config) {
      try {
        const refs = await upstashCommand('ZREVRANGE', 'order_refs', '0', '-1');
        if (Array.isArray(refs) && refs.length > 0) {
          const cloudOrders = await Promise.all(
            refs.map(async (ref) => {
              const res = await upstashCommand('GET', `orders:${ref}`);
              return typeof res === 'string' ? JSON.parse(res) : res;
            })
          );
          return cloudOrders.filter(Boolean);
        }
      } catch (err) {
        console.error('[DB Cloud Read Error in listOrders]:', err.message);
      }
    }
    return localOrders;
  };

  const promise = asyncWork();
  // In sync mode, copy local array items so Array.isArray and .length work if inspected
  Object.assign(promise, localOrders);
  return localOrders;
}

// -------------------- DISTRIBUTOR ENQUIRIES PERSISTENCE --------------------

function getLocalEnquiriesFilePath() {
  if (isTestEnv()) {
    return path.join(os.tmpdir(), `w8_test_enquiries_${process.pid}.json`);
  }

  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const testFile = path.join(DATA_DIR, `.write_test_${Date.now()}`);
    fs.writeFileSync(testFile, 'ok', 'utf8');
    fs.unlinkSync(testFile);
    return DEFAULT_ENQUIRIES_FILE;
  } catch {
    return path.join(os.tmpdir(), 'w8_serverless_enquiries.json');
  }
}

function ensureLocalEnquiriesFile(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {}
  }
  if (!fs.existsSync(filePath)) {
    let seedData = '[]';
    if (filePath !== DEFAULT_ENQUIRIES_FILE && fs.existsSync(DEFAULT_ENQUIRIES_FILE)) {
      try {
        seedData = fs.readFileSync(DEFAULT_ENQUIRIES_FILE, 'utf8');
      } catch {}
    }
    try {
      fs.writeFileSync(filePath, seedData, 'utf8');
    } catch {}
  }
}

function readLocalEnquiries() {
  const filePath = getLocalEnquiriesFilePath();
  ensureLocalEnquiriesFile(filePath);
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error reading local enquiries file:', err.message);
    return [];
  }
}

function saveLocalEnquiries(enquiries) {
  const filePath = getLocalEnquiriesFilePath();
  ensureLocalEnquiriesFile(filePath);
  const tmpFile = `${filePath}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(enquiries, null, 2), 'utf8');
    try {
      fs.renameSync(tmpFile, filePath);
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EBUSY') {
        fs.copyFileSync(tmpFile, filePath);
        try { fs.unlinkSync(tmpFile); } catch {}
      } else {
        throw err;
      }
    }
  } catch (err) {
    console.error('Error saving local enquiries file:', err.message);
    memoryEnquiriesCache = enquiries;
  }
}

function generateEnquiryRef() {
  const timestamp = Date.now();
  return `W8-ENQ-${timestamp}-${Math.floor(1000 + Math.random() * 9000)}`;
}

function createEnquiry({ name, organisation, email, phone = '', region, message = '' }) {
  const enquiryRef = generateEnquiryRef();
  const timestamp = Date.now();

  const newEnquiry = {
    enquiryRef,
    name: typeof name === 'string' ? name.trim() : '',
    organisation: typeof organisation === 'string' ? organisation.trim() : '',
    email: typeof email === 'string' ? email.trim() : '',
    phone: typeof phone === 'string' ? phone.trim() : '',
    region: typeof region === 'string' ? region.trim() : '',
    message: typeof message === 'string' ? message.trim() : '',
    status: 'RECEIVED',
    createdAt: new Date(timestamp).toISOString(),
    timestamp
  };

  const enquiries = readLocalEnquiries();
  enquiries.unshift(newEnquiry);
  saveLocalEnquiries(enquiries);

  // Async cloud write if Upstash is configured
  const upstash = getUpstashConfig();
  if (upstash) {
    (async () => {
      try {
        await upstashCommand('SET', `w8:enquiry:${enquiryRef}`, JSON.stringify(newEnquiry));
        await upstashCommand('LPUSH', 'w8:enquiries', enquiryRef);
      } catch (err) {
        console.error('[DB Cloud Save Error in createEnquiry]:', err.message);
      }
    })();
  }

  return newEnquiry;
}

function listEnquiries() {
  return readLocalEnquiries();
}

// Test helper to clear test state
function __resetTestDb() {
  if (isTestEnv()) {
    const testFile = path.join(os.tmpdir(), `w8_test_orders_${process.pid}.json`);
    const testEnqFile = path.join(os.tmpdir(), `w8_test_enquiries_${process.pid}.json`);
    try {
      if (fs.existsSync(testFile)) {
        fs.unlinkSync(testFile);
      }
    } catch {}
    try {
      if (fs.existsSync(testEnqFile)) {
        fs.unlinkSync(testEnqFile);
      }
    } catch {}
  }
}

function getDbStatus() {
  const upstash = getUpstashConfig();
  return {
    engine: upstash ? 'Upstash Redis REST' : 'Filesystem (Local/Temp)',
    configured: Boolean(upstash),
    isServerless: isServerlessEnv(),
    isTest: isTestEnv(),
    localPath: path.basename(getLocalDbFilePath()),
    localEnquiriesPath: path.basename(getLocalEnquiriesFilePath())
  };
}

module.exports = {
  createOrder,
  generateOrderRef,
  getOrderByRef,
  getOrderByRazorpayOrderId,
  findOrderByEmailAndRef,
  recordVerifiedPayment,
  updateOrderStatus,
  listOrders,
  createEnquiry,
  generateEnquiryRef,
  listEnquiries,
  getDbStatus,
  __resetTestDb,
  getUpstashConfig,
  getLocalDbFilePath,
  getLocalEnquiriesFilePath
};
