const handler = require('../../api/create-order');

// Netlify Functions Lambda Entry Point
exports.handler = handler.handler || handler;
