const handler = require('../../api/order-status');

// Netlify Functions Lambda Entry Point
exports.handler = handler.handler || handler;
