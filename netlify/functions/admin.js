const handler = require('../../api/admin-orders');

// Netlify Functions Lambda Entry Point (handles /api/admin/orders alias)
exports.handler = handler.handler || handler;
