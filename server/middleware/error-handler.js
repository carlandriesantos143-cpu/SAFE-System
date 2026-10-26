/**
 * @file middleware/error-handler.js
 * @description The two fallback responses of the API: unknown route and unhandled error.
 */
const { json } = require('../lib/http');

/**
 * Answers 404 { error: 'Not found' } for an /api/ route no handler matched (after the gate passed).
 * @param {import('http').ServerResponse} res
 * @returns {void}
 */
function notFound(res) {
  json(res, { error: 'Not found' }, 404);
}

/**
 * Answers an error thrown by a handler.
 * An error created with lib/http.js httpError() keeps its 4xx status (for example 413 from readBody when a body
 * is over its size limit); anything else is answered 500 { error: <message> } (for example a malformed JSON body
 * on a route that parses the body directly).
 * @param {import('http').ServerResponse} res
 * @param {Error & {status?: number}} e
 * @returns {void}
 */
function serverError(res, e) {
  if (res.headersSent) { try { res.end(); } catch {} return; }   // a reply already started: just close it
  const status = (e && Number.isInteger(e.status) && e.status >= 400 && e.status < 500) ? e.status : 500;
  // 413: the client may still be uploading, so close the connection after this reply.
  return json(res, { error: (e && e.message) || 'Server error' }, status, status === 413 ? { Connection: 'close' } : {});
}

module.exports = { notFound, serverError };
