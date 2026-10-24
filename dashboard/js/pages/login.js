/**
 * @file dashboard/js/pages/login.js
 * @description Dashboard sign-in (POST /api/auth/login); stores the session token and role in sessionStorage.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 */
const API = window.location.hostname === 'localhost'
  ? 'http://localhost:8080/api'
  : `https://${window.location.hostname}/api`;

if (sessionStorage.getItem('safe_token')) window.location.href = 'index.html';

document.addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

/** Shows or hides the password. */
function togglePw() {
  const inp = document.getElementById('inp-pass');
  inp.type = inp.type === 'password' ? 'text' : 'password';
}

/** Signs in with the entered credentials; Enter also submits. @returns {Promise<void>} */
async function doLogin() {
  const user = document.getElementById('inp-user').value.trim();
  const pass = document.getElementById('inp-pass').value;
  const err  = document.getElementById('login-error');
  const btn  = document.getElementById('login-btn');

  err.style.display = 'none';

  if (!user || !pass) {
    err.textContent = 'Please enter username and password.';
    err.style.display = 'block';
    return;
  }

  btn.textContent = 'Signing in…';
  btn.disabled = true;

  try {
    const res  = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: user, password: pass }),
    });
    const data = await res.json();

    if (data.success) {
      sessionStorage.setItem('safe_token', data.token);
      sessionStorage.setItem('safe_user', user);
      sessionStorage.setItem('safe_role', data.role || 'superadmin');
      window.location.href = 'index.html';
    } else {
      err.textContent = 'Incorrect username or password.';
      err.style.display = 'block';
      document.getElementById('inp-pass').value = '';
    }
  } catch(e) {
    err.textContent = 'Cannot connect to server. Make sure the API is running.';
    err.style.display = 'block';
  } finally {
    btn.textContent = 'Sign in';
    btn.disabled = false;
  }
}
