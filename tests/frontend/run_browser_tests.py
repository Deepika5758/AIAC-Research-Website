import argparse
import functools
import http.server
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
BASE_URI = REPO_ROOT.as_uri()
SITE_EXCLUDE_DIRS = {"backend", "docs", "tests", ".git", ".agent", "node_modules", "scripts", ".claude"}


def copy_site(dest):
    """Copy the static site WITHOUT the git-ignored runtime-config.js (real
    project config must never be used by automated tests)."""
    dest = pathlib.Path(dest)

    def ignore(directory, names):
        top = pathlib.Path(directory).resolve() == REPO_ROOT
        return {n for n in names if (top and n in SITE_EXCLUDE_DIRS) or n == "runtime-config.js"
                or n.endswith((".zip", ".png", ".jpg", ".jpeg", ".webp"))}

    shutil.copytree(REPO_ROOT, dest, ignore=ignore)
    return dest

DEFAULT_BROWSER_CANDIDATES = [
    os.environ.get('AIAC_TEST_BROWSER', ''),
    shutil.which('msedge') or '',
    shutil.which('google-chrome') or '',
    shutil.which('chromium') or '',
    shutil.which('chromium-browser') or '',
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
]


def find_browser():
    for candidate in DEFAULT_BROWSER_CANDIDATES:
        if candidate and pathlib.Path(candidate).is_file():
            return candidate
    raise RuntimeError(
        'No headless Chromium/Edge browser found. Set AIAC_TEST_BROWSER to a valid browser binary.'
    )


def build_runner_html(base_ref, mock_uri):
    return f"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>AIAC Frontend Browser Verification</title></head>
<body>
<pre id="out">RUNNING</pre>
<script>
const BASE = {base_ref!r};
const MOCK_URI = {mock_uri!r};
const results = [];
function assert(cond, label, extra) {{
  results.push((cond ? 'PASS ' : 'FAIL ') + label + (extra ? ' :: ' + extra : ''));
}}

function loadFrame(url, width = 1280) {{
  return new Promise((resolve) => {{
    const f = document.createElement('iframe');
    f.style.width = width + 'px';
    f.style.height = '900px';
    f.style.border = '0';
    const errors = [];
    f.addEventListener('load', () => {{
      const w = f.contentWindow;
      w.addEventListener('error', (e) => errors.push('err:' + e.message));
      w.addEventListener('unhandledrejection', (e) => errors.push('rej:' + e.reason));
      setTimeout(() => resolve({{ f, w, d: f.contentDocument, errors }}), 800);
    }});
    f.src = url;
    document.body.appendChild(f);
  }});
}}

const EXPECTED_NAV = [
  'Overview', 'Research', 'Pods', 'Projects', 'Outputs',
  'People', 'Reproducibility', 'Updates', 'Apply to AIAC', 'Member Login'
];

(async () => {{
  try {{
    // 1. Homepage desktop & mobile navigation
    {{
      const {{ f, w, d, errors }} = await loadFrame(BASE + '/index.html', 1280);
      assert(errors.length === 0, 'index desktop: zero console/page errors', JSON.stringify(errors));
      const navLabels = [...d.querySelector('header > div nav').querySelectorAll('a')].map(a => a.textContent.trim());
      assert(JSON.stringify(navLabels) === JSON.stringify(EXPECTED_NAV), 'index desktop: exact 10 navigation links', JSON.stringify(navLabels));
      assert(!d.querySelector('a[href*="register.html"]') && !/\\bRegister\\b/i.test(d.querySelector('header').textContent), 'index desktop: no Register links');
      assert(!/\\bSign In\\b/i.test(d.querySelector('header > div nav').textContent), 'index desktop: Sign In renamed to Member Login');
      f.remove();

      const mob = await loadFrame(BASE + '/index.html', 390);
      assert(mob.errors.length === 0, 'index mobile: zero errors', JSON.stringify(mob.errors));
      mob.d.getElementById('mobile-menu-button').click();
      await new Promise(r => setTimeout(r, 100));
      const mobileLabels = [...mob.d.querySelectorAll('#mobile-menu nav a')].map(a => a.textContent.trim());
      assert(JSON.stringify(mobileLabels) === JSON.stringify(EXPECTED_NAV), 'index mobile: exact 10 mobile links', JSON.stringify(mobileLabels));
      assert(!mob.d.querySelector('#mobile-menu a[href*="register.html"]'), 'index mobile: no Register links');
      mob.f.remove();
    }}

    // 2. Click-through navigation: Apply to AIAC & Member Login
    {{
      const p1 = await loadFrame(BASE + '/index.html', 1280);
      p1.d.querySelector('header > div nav a[href="application.html"]').click();
      await new Promise(r => setTimeout(r, 700));
      assert(p1.w.location.pathname.endsWith('/application.html') && !!p1.f.contentDocument.getElementById('student-application-form'), 'Apply to AIAC opens existing application form');
      p1.f.remove();

      const p2 = await loadFrame(BASE + '/index.html', 1280);
      p2.d.querySelector('header > div nav a[href="auth/login.html"]').click();
      await new Promise(r => setTimeout(r, 700));
      assert(p2.w.location.pathname.endsWith('/auth/login.html') && !!p2.f.contentDocument.getElementById('login-form'), 'Member Login opens existing login page');
      p2.f.remove();
    }}

    // 3. Retired registration & login pages
    {{
      const reg = await loadFrame(BASE + '/auth/register.html', 1280);
      assert(reg.errors.length === 0, 'retired register: zero errors', JSON.stringify(reg.errors));
      assert(!reg.d.getElementById('register-form') && reg.d.querySelectorAll('input, select, textarea').length === 0, 'retired register: no account or role selection form');
      assert(!!reg.d.getElementById('register-disabled-notice'), 'retired register: displays institutional admission notice');
      assert(reg.d.getElementById('apply-to-aiac-link').getAttribute('href') === '../application.html', 'retired register: Apply to AIAC link intact');
      assert(reg.d.getElementById('member-login-link').getAttribute('href') === 'login.html', 'retired register: Member Login link intact');
      reg.f.remove();

      const log = await loadFrame(BASE + '/auth/login.html', 1280);
      assert(log.errors.length === 0, 'login: zero errors', JSON.stringify(log.errors));
      assert(!log.d.querySelector('a[href*="register.html"]') && !!log.d.querySelector('a[href="../application.html"]'), 'login: links to Apply to AIAC instead of register.html');
      log.d.getElementById('login-email').value = 'member@bmsit.in';
      log.d.getElementById('login-password').value = 'Password123!';
      log.d.getElementById('login-form').dispatchEvent(new log.w.Event('submit', {{ bubbles: true, cancelable: true }}));
      await new Promise(r => setTimeout(r, 150));
      assert(/placeholder/i.test(log.d.getElementById('auth-alert').textContent) && log.d.getElementById('auth-session-panel').classList.contains('hidden'), 'login: missing config fails closed');
      log.f.remove();
    }}

    // 4. Mocked SDK login + guard tests
    {{
      const {{ f, w, d, errors }} = await loadFrame(MOCK_URI, 1280);
      await new Promise(r => setTimeout(r, 900));
      const subOut = d.getElementById('subout') ? d.getElementById('subout').textContent : '';
      subOut.split('\\n').filter(Boolean).forEach(line => results.push(line));
      assert(errors.length === 0, 'mocked auth flow: zero errors', JSON.stringify(errors));
      f.remove();
    }}

    // 5. Admin pages fail closed without a verified Admin session (Phase 7B.6).
    //    Live-data behaviour is covered by run_integration_tests.py.
    for (const page of ['index.html', 'applications.html', 'users.html']) {{
      const adm = await loadFrame(BASE + '/admin/' + page, 1280);
      await new Promise(r => setTimeout(r, 600));
      const doc = adm.f.contentDocument;
      const locked = doc.documentElement.classList.contains('aiac-auth-pending') || adm.f.contentWindow.location.pathname.endsWith('/auth/login.html');
      assert(locked, 'admin ' + page + ': content locked without a verified Admin session');
      assert(!/fictional|MOCK DATA MODE|DEMO MODE/i.test(doc.body ? doc.body.textContent : ''), 'admin ' + page + ': no mock/demo data');
      assert(!!doc.querySelector('#admin-sidebar a[href="applications.html"]') || adm.f.contentWindow.location.pathname.endsWith('/auth/login.html'), 'admin ' + page + ': sidebar Applications link present');
      adm.f.remove();
    }}
  }} catch (e) {{
    results.push('FAIL EXCEPTION :: ' + e.message + ' ' + e.stack);
  }}
  document.getElementById('out').textContent = results.join('\\n');
}})();
</script>
</body>
</html>
"""


def build_mock_html(base_ref):
    return f"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Mocked Auth + Guard Flow</title></head>
<body>
<pre id="subout"></pre>
<script>
const lines = [];
function ok(c, l, e) {{ lines.push((c ? 'PASS ' : 'FAIL ') + l + (e ? ' :: ' + e : '')); }}
let signUpCalls = 0;
const mockState = {{ session: {{ access_token: 'restored-jwt', expires_at: Math.floor(Date.now()/1000)+3600, user: {{ id: 'u-restored', email: 'restored@bmsit.in' }} }}, listeners: [] }};
window.AIAC_SUPABASE_CONFIG = {{ url: 'https://demo-project.supabase.co', anonKey: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig' }};
window.AIAC_API_BASE = 'http://api.invalid';
window.__AIAC_SUPABASE_SDK__ = {{
  createClient() {{
    return {{
      auth: {{
        async signUp() {{ signUpCalls++; return {{ data: {{}}, error: null }}; }},
        async signInWithPassword({{ email, password }}) {{
          if (password !== 'GoodPass1!') return {{ data: {{}}, error: {{ message: 'Invalid login credentials' }} }};
          mockState.session = {{ access_token: 'jwt-abc', expires_at: Math.floor(Date.now()/1000)+3600, user: {{ id: 'u-2', email }} }};
          mockState.listeners.forEach(cb => cb('SIGNED_IN', mockState.session));
          return {{ data: {{ user: mockState.session.user, session: mockState.session }}, error: null }};
        }},
        async getSession() {{ return {{ data: {{ session: mockState.session }}, error: null }}; }},
        async refreshSession() {{ return {{ data: {{ session: mockState.session, user: mockState.session?.user }}, error: null }}; }},
        async signOut() {{
          mockState.session = null;
          mockState.listeners.forEach(cb => cb('SIGNED_OUT', null));
          return {{ error: null }};
        }},
        onAuthStateChange(cb) {{
          mockState.listeners.push(cb);
          return {{ data: {{ subscription: {{ unsubscribe() {{}} }} }} }};
        }}
      }}
    }};
  }}
}};
</script>
<div id="auth-session-panel" class="hidden"><span id="auth-session-email"></span><button id="auth-signout-btn" type="button"></button></div>
<div id="auth-alert" class="hidden"></div>
<form id="login-form">
  <input id="login-email" type="email"><span id="login-email-error" class="hidden"></span>
  <input id="login-password" type="password"><span id="login-password-error" class="hidden"></span>
  <button id="login-submit-btn" type="submit">Member Login →</button>
</form>
<div id="reg-alert" class="hidden"></div>
<form id="register-form">
  <button id="register-submit-btn" type="submit">Legacy Submit</button>
</form>
<script type="module" src="{base_ref}/assets/js/auth/auth-ui.js"></script>
<script type="module">
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
await sleep(300);
ok(!document.getElementById('auth-session-panel').classList.contains('hidden') && document.getElementById('auth-session-email').textContent === 'restored@bmsit.in', 'session restored on load');

document.getElementById('auth-signout-btn').click();
await sleep(100);
ok(document.getElementById('auth-session-panel').classList.contains('hidden'), 'auth-signout-btn clears session panel');

document.getElementById('login-email').value = 'member@bmsit.in';
document.getElementById('login-password').value = 'WrongPass';
document.getElementById('login-form').dispatchEvent(new Event('submit', {{ bubbles: true, cancelable: true }}));
await sleep(100);
ok(/invalid email address or password/i.test(document.getElementById('auth-alert').textContent), 'invalid login shows error');

document.getElementById('login-email').value = 'member@bmsit.in';
document.getElementById('login-password').value = 'GoodPass1!';
document.getElementById('login-form').dispatchEvent(new Event('submit', {{ bubbles: true, cancelable: true }}));
await sleep(100);
ok(!document.getElementById('auth-session-panel').classList.contains('hidden') && document.getElementById('auth-session-email').textContent === 'member@bmsit.in', 'valid login updates session panel');
ok(/mock/.test(location.pathname) && !/Admin/.test(document.getElementById('auth-session-panel').textContent.replace('Admin Portal', '')), 'valid Supabase login without backend verification grants no portal access or role');
ok(document.getElementById('login-password').value === '', 'login clears password input');
ok(Object.keys(localStorage).every(k => k === 'aiac_remember_session') && Object.keys(sessionStorage).length === 0, 'no manual tokens/passwords/roles stored in browser storage');

ok(document.getElementById('register-submit-btn').disabled === true, 'legacy register form guard disables submit button');
document.getElementById('register-form').dispatchEvent(new Event('submit', {{ bubbles: true, cancelable: true }}));
await sleep(100);
ok(/disabled/i.test(document.getElementById('reg-alert').textContent) && signUpCalls === 0, 'legacy register submit blocked without calling SDK signUp');
document.getElementById('subout').textContent = lines.join('\\n');
</script>
</body>
</html>
"""


def run_browser(browser_exe, extra_args, use_http=False, timeout=45):
    profile = tempfile.mkdtemp(prefix='aiac-browser-')
    try:
        cmd = [
            browser_exe,
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--disable-web-security',
            '--allow-file-access-from-files',
            f'--user-data-dir={profile}',
        ]
        if not use_http:
            cmd.append('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
        cmd.extend(extra_args)
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    finally:
        shutil.rmtree(profile, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description='Run headless browser verification tests for AIAC frontend.')
    parser.add_argument('--http', action='store_true', help='Serve via local HTTP on 127.0.0.1 instead of file:// URLs')
    parser.add_argument('--screenshots-dir', default='', help='Optional directory to save desktop/mobile PNG captures')
    args = parser.parse_args()

    browser_exe = find_browser()
    temp_dir = pathlib.Path(tempfile.mkdtemp(prefix='aiac-test-suite-'))
    httpd = None
    try:
        site_dir = copy_site(temp_dir / 'site')
        if args.http:
            runner_box = {'runner': '', 'mock': ''}

            class Handler(http.server.SimpleHTTPRequestHandler):
                def do_GET(self):
                    if self.path == '/__test__/runner.html':
                        body = runner_box['runner'].encode('utf-8')
                    elif self.path == '/__test__/mock.html':
                        body = runner_box['mock'].encode('utf-8')
                    else:
                        return super().do_GET()
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/html; charset=utf-8')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

                def log_message(self, format, *fmt_args):
                    pass

            handler = functools.partial(Handler, directory=str(site_dir))
            httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
            port = httpd.server_address[1]
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base_ref = f'http://127.0.0.1:{port}'
            mock_ref = f'{base_ref}/__test__/mock.html'
            runner_ref = f'{base_ref}/__test__/runner.html'
            runner_box['mock'] = build_mock_html(base_ref)
            runner_box['runner'] = build_runner_html(base_ref, mock_ref)
        else:
            mock_path = temp_dir / 'auth_mock_test.html'
            runner_path = temp_dir / 'runner.html'
            mock_path.write_text(build_mock_html(site_dir.as_uri()), encoding='utf-8')
            runner_path.write_text(build_runner_html(site_dir.as_uri(), mock_path.as_uri()), encoding='utf-8')
            base_ref = site_dir.as_uri()
            runner_ref = runner_path.as_uri()

        proc = run_browser(browser_exe, ['--virtual-time-budget=15000', '--dump-dom', runner_ref], use_http=args.http)
        m = re.search(r'<pre id="out">(.*?)</pre>', proc.stdout, re.S)
        if not m:
            print('NO TEST OUTPUT IN DOM; stderr:', proc.stderr[:600])
            sys.exit(1)

        output = m.group(1).strip()
        print(output)
        if 'FAIL ' in output or output == 'RUNNING':
            sys.exit(1)

        if args.screenshots_dir:
            shots_dir = pathlib.Path(args.screenshots_dir)
            shots_dir.mkdir(parents=True, exist_ok=True)
            for name, size, rel in [
                ('applications-desktop.png', '1280,860', '/admin/applications.html'),
                ('applications-mobile.png', '390,844', '/admin/applications.html'),
            ]:
                out_png = shots_dir / name
                p = run_browser(
                    browser_exe,
                    [f'--window-size={size}', '--virtual-time-budget=2500', f'--screenshot={out_png}', base_ref + rel],
                    use_http=args.http,
                )
                print(f'SCREENSHOT {name}: rc={p.returncode} exists={out_png.exists()}')
    finally:
        if httpd is not None:
            httpd.shutdown()
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == '__main__':
    main()
