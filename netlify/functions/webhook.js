const handler = require('../../api/webhook');

// Netlify Functions Lambda Entry Point
exports.handler = handler.handler || handler;
