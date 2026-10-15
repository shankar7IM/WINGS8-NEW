const handler = require('../../api/verify-payment');

// Netlify Functions Lambda Entry Point
exports.handler = handler.handler || handler;
