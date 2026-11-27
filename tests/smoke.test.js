import test from "node:test";
import assert from "node:assert/strict";

process.env.SESSION_SECRET ||= "test-session-secret-only-for-tests";
process.env.NODE_ENV = "test";
const { default: app } = await import("../index.js");

async function withServer(callback) {
  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await callback(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function sessionCookie(headers) {
  const cookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  const raw = cookies.find((cookie) => cookie.startsWith("kitchain.sid=")) || headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

test("public pages render with a session and CSRF token", async () => {
  await withServer(async (baseUrl) => {
    const homeResponse = await fetch(`${baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    assert.equal(homeResponse.headers.get("x-content-type-options"), "nosniff");
    assert.equal(homeResponse.headers.get("x-frame-options"), "DENY");
    const homeHtml = await homeResponse.text();
    assert.match(homeHtml, /Good food\. Easy ordering\./);

    const cookie = sessionCookie(homeResponse.headers);
    assert.ok(cookie.startsWith("kitchain.sid="), "expected a session cookie");

    const loginResponse = await fetch(`${baseUrl}/login`, { headers: { cookie } });
    assert.equal(loginResponse.status, 200);
    const loginHtml = await loginResponse.text();
    assert.match(loginHtml, /name="_csrf" value="[a-f0-9]+"/);
  });
});

test("POST forms without a CSRF token are rejected", async () => {
  await withServer(async (baseUrl) => {
    const initial = await fetch(`${baseUrl}/login`);
    const cookie = sessionCookie(initial.headers);

    const response = await fetch(`${baseUrl}/login`, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ email: "nobody@example.com", password: "wrong-password" }),
      redirect: "manual"
    });

    assert.equal(response.status, 403);
    const html = await response.text();
    assert.match(html, /security token was missing or invalid/);
  });
});

test("unknown pages return the shared 404 view", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(response.status, 404);
    const html = await response.text();
    assert.match(html, /We could not find that page/);
  });
});
