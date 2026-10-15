const handler = require('../../api/diagnostic');

// Netlify Functions Lambda Entry Point
exports.handler = handler.handler || handler;
