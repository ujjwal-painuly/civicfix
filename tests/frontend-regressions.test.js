const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

function handlerBetween(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.notEqual(start, -1, `Missing handler: ${startMarker}`);
  assert.notEqual(end, -1, `Missing handler end: ${endMarker}`);
  return appSource.slice(start, end);
}

test('sign-up/sign-in handler captures the form before awaiting and resets the captured form', () => {
  const handler = handlerBetween(
    "$('#auth-form').addEventListener('submit'",
    "$('#report-form').addEventListener('submit'"
  );
  const capture = handler.indexOf('const form = event.currentTarget;');
  const firstAwait = handler.indexOf('await api(');
  assert.ok(capture >= 0 && capture < firstAwait, 'form reference must be captured before the first await');
  assert.match(handler, /new FormData\(form\)/);
  assert.match(handler, /form\.reset\(\)/);
  assert.doesNotMatch(handler, /event\.currentTarget\.reset\(\)/);
});

test('report submission handler captures the form before awaiting and resets the captured form', () => {
  const handler = handlerBetween(
    "$('#report-form').addEventListener('submit'",
    "$('#track-form').addEventListener('submit'"
  );
  const capture = handler.indexOf('const form = event.currentTarget;');
  const firstAwait = handler.indexOf('await api(');
  assert.ok(capture >= 0 && capture < firstAwait, 'form reference must be captured before the first await');
  assert.match(handler, /new FormData\(form\)/);
  assert.match(handler, /form\.reset\(\)/);
  assert.doesNotMatch(handler, /event\.currentTarget\.reset\(\)/);
});
