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
 * Answers 500 { error: <message> } when a handler throws (for example a malformed JSON body
 * on a route that parses the body directly).
 * @param {import('http').ServerResponse} res
 * @param {Error} e
 * @returns {void}
 */
function serverError(res, e) { return json(res, { error: e.message }, 500); }

module.exports = { notFound, serverError };
