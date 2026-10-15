const handler = require('../../api/admin-orders');

// Netlify Functions Lambda Entry Point
exports.handler = handler.handler || handler;
