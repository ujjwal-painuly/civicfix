const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createHarness() {
  const elements = new Map();
  const authButtons = [];

  function getElement(selector) {
    if (elements.has(selector)) return elements.get(selector);

    const element = {
      selector,
      listeners: {},
      values: {},
      dataset: {},
      resetCalls: 0,
      disabled: false,
      classList: {
        add() {},
        remove() {},
        toggle() {}
      },
      addEventListener(type, handler) {
        this.listeners[type] = handler;
      },
      querySelector(childSelector) {
        return getElement(selector + ' ' + childSelector);
      },
      focus() {},
      scrollIntoView() {},
      reset() {
        this.resetCalls += 1;
      }
    };

    elements.set(selector, element);
    return element;
  }

  const registerButton = getElement('[data-auth-mode="register"]');
  registerButton.dataset.authMode = 'register';
  const loginButton = getElement('[data-auth-mode="login"]');
  loginButton.dataset.authMode = 'login';
  authButtons.push(registerButton, loginButton);

  const document = {
    querySelector: getElement,
    querySelectorAll(selector) {
      return selector === '[data-auth-mode]' ? authButtons : [];
    }
  };

  class FakeFormData {
    constructor(form) {
      this.form = form;
    }
    entries() {
      return Object.entries(this.form.values)[Symbol.iterator]();
    }
  }

  async function mockFetch(input, options = {}) {
    const url = new URL(String(input), 'http://localhost');
    const method = String(options.method || 'GET').toUpperCase();
    let status = 200;
    let body = {};

    if (url.pathname === '/api/dashboard/summary') {
      body = { total: 0, open: 0, inProgress: 0, resolved: 0 };
    } else if (url.pathname === '/api/graph') {
      body = { nodes: [], edges: [] };
    } else if (url.pathname === '/api/reports' && method === 'GET') {
      body = { reports: [], page: 1, total: 0, hasMore: false };
    } else if (url.pathname === '/api/auth/me') {
      status = 401;
      body = { error: 'Not signed in.' };
    } else if (
      (url.pathname === '/api/auth/register' || url.pathname === '/api/auth/login') &&
      method === 'POST'
    ) {
      body = { user: { id: 'test-user', name: 'Test Citizen', role: 'citizen' } };
    } else if (url.pathname === '/api/reports' && method === 'POST') {
      body = { report: { _id: '0123456789abcdef01234567' } };
    } else {
      status = 404;
      body = { error: 'Unexpected test request: ' + method + ' ' + url.pathname };
    }

    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get() { return null; } },
      async json() { return body; }
    };
  }

  const appSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  vm.runInNewContext(appSource, {
    document,
    fetch: mockFetch,
    FormData: FakeFormData,
    URLSearchParams,
    CSS: { escape(value) { return String(value); } },
    setTimeout() { return 1; },
    clearTimeout() {}
  }, { filename: 'public/app.js' });

  return {
    authForm: getElement('#auth-form'),
    reportForm: getElement('#report-form'),
    loginButton,
    registerButton
  };
}

async function submitWithExpiredCurrentTarget(form) {
  assert.equal(typeof form.listeners.submit, 'function', 'submit handler should be registered');
  const event = {
    currentTarget: form,
    preventDefault() {}
  };

  const pending = form.listeners.submit(event);
  // Browsers clear Event.currentTarget when dispatch finishes, before awaited work resumes.
  event.currentTarget = null;
  await pending;
}

async function bootHarness() {
  const harness = createHarness();
  await new Promise((resolve) => setImmediate(resolve));
  return harness;
}

test('sign-up form resets after the API request completes', async () => {
  const harness = await bootHarness();
  harness.authForm.values = {
    name: 'Test Citizen',
    email: 'citizen@example.test',
    password: 'strong-password'
  };

  await submitWithExpiredCurrentTarget(harness.authForm);

  assert.equal(harness.authForm.resetCalls, 1);
});

test('login form resets after the API request completes', async () => {
  const harness = await bootHarness();
  harness.loginButton.listeners.click();

  harness.authForm.values = {
    email: 'citizen@example.test',
    password: 'strong-password'
  };

  await submitWithExpiredCurrentTarget(harness.authForm);

  assert.equal(harness.authForm.resetCalls, 1);
});

test('report form resets after the API request completes', async () => {
  const harness = await bootHarness();
  harness.reportForm.values = {
    title: 'Broken streetlight',
    description: 'The light is not working.',
    category: 'Streetlight',
    nodeId: 'central-square',
    severity: '3'
  };

  await submitWithExpiredCurrentTarget(harness.reportForm);

  assert.equal(harness.reportForm.resetCalls, 1);
});
