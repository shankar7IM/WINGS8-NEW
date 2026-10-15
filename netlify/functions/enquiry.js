const handler = require('../../api/enquiry');

// Netlify Functions Lambda Entry Point
exports.handler = handler.handler || handler;
