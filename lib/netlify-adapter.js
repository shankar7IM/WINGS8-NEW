/**
 * Netlify Functions Adapter for Express/Vercel-style (req, res) handlers.
 * Translates Netlify Functions event/context into standard req/res objects
 * and captures response data into the expected Netlify return format.
 */

function netlifyAdapter(handler) {
  return async function netlifyFunctionHandler(event, context) {
    const method = (event.httpMethod || 'GET').toUpperCase();

    // Normalize incoming headers to lowercase
    const headers = {};
    if (event.headers && typeof event.headers === 'object') {
      for (const [k, v] of Object.entries(event.headers)) {
        headers[k.toLowerCase()] = v;
      }
    }

    // Decode raw body
    let rawBody = event.body || '';
    if (event.isBase64Encoded && rawBody) {
      try {
        rawBody = Buffer.from(rawBody, 'base64').toString('utf8');
      } catch {
        // Fallback to original body if decoding fails
      }
    }

    // Parse body for JSON requests
    let body = {};
    if (rawBody && typeof rawBody === 'string') {
      const contentType = headers['content-type'] || '';
      if (contentType.includes('application/json') || rawBody.trim().startsWith('{') || rawBody.trim().startsWith('[')) {
        try {
          body = JSON.parse(rawBody);
        } catch {
          body = rawBody;
        }
      } else {
        body = rawBody;
      }
    }

    // Default CORS and security response headers
    const responseHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-admin-key, x-razorpay-signature',
      'Cache-Control': 'no-store, no-cache, must-revalidate'
    };

    // Fast-path OPTIONS preflight requests
    if (method === 'OPTIONS') {
      return {
        statusCode: 200,
        headers: responseHeaders,
        body: ''
      };
    }

    // Query string parameters
    const query = event.queryStringParameters || {};

    const req = {
      method,
      headers,
      query,
      body,
      rawBody,
      url: event.path || '/'
    };

    let statusCode = 200;
    let responseBody = '';
    let isEnded = false;

    const res = {
      statusCode: 200,
      headers: responseHeaders,
      setHeader(name, value) {
        responseHeaders[name] = value;
        return this;
      },
      status(code) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      json(data) {
        responseHeaders['Content-Type'] = 'application/json; charset=utf-8';
        responseBody = JSON.stringify(data);
        isEnded = true;
        return this;
      },
      end(data) {
        if (data !== undefined && data !== null) {
          responseBody = typeof data === 'string' ? data : JSON.stringify(data);
        }
        isEnded = true;
        return this;
      },
      send(data) {
        if (typeof data === 'object' && data !== null) {
          return this.json(data);
        }
        responseBody = String(data !== undefined && data !== null ? data : '');
        isEnded = true;
        return this;
      }
    };

    try {
      await handler(req, res);
      return {
        statusCode,
        headers: responseHeaders,
        body: responseBody
      };
    } catch (err) {
      console.error(`[Netlify Function Error] on ${event.path || 'unknown route'}:`, err);
      return {
        statusCode: 500,
        headers: {
          ...responseHeaders,
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify({
          ok: false,
          error: err.message || 'Internal server error'
        })
      };
    }
  };
}

module.exports = { netlifyAdapter };
