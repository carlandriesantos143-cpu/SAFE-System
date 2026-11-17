/**
 * @file dashboard/js/shared/page-auth.js
 * @description Page preamble shared by Manage, Settings, Reports, Live, Events and Sensor: login redirect, token-attached fetch, logout and the API base URL.
 * Formerly an identical inline block at the top of each of the six pages. Loaded first in each page's script list.
 * Defines the globals API, _fetch and doLogout() used by the page scripts that follow.
 * The server (session + role check per route) remains the real access control.
 */
(function(){
  var t = sessionStorage.getItem('safe_token');
  if(!t) window.location.replace('/dashboard/login');
})();
// Patch fetch to always send token
(function(){
  var _f = window.fetch.bind(window);
  window.fetch = function(url,opts){
    opts = opts||{};
    opts.headers = opts.headers||{};
    opts.headers['x-safe-token'] = sessionStorage.getItem('safe_token')||'';
    return _f(url,opts);
  };
})();
/** Clears the session and opens the sign-in page. @returns {void} */
function doLogout(){
  sessionStorage.removeItem('safe_token');
  sessionStorage.removeItem('safe_user');
  window.location.replace('/dashboard/login');
}

const API = window.location.hostname === 'localhost'
  ? 'http://localhost:8080/api'
  : `https://${window.location.hostname}/api`;

// Auth check
// Attach token to all fetch calls
const _fetch = window.fetch.bind(window);
window.fetch = function(url, opts) {
  opts = opts || {};
  opts.headers = opts.headers || {};
  opts.headers['x-safe-token'] = sessionStorage.getItem('safe_token') || '';
  return _fetch(url, opts);
};