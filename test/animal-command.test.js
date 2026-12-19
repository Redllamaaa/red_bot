import test from "node:test";
import assert from "node:assert/strict";
import { commandRegistry } from "../src/commandRegistry.js";

test("animal commands download and return a Discord image attachment", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return calls.length === 1
      ? Response.json({
          image: "https://images.example.net/example.jpeg",
          fact: "A test fact.",
        })
      : new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "image/jpeg", "content-length": "3" },
        });
  };

  const result = await commandRegistry.cat();

  assert.equal(result.text, "A test fact.");
  assert.equal(result.image.name, "animal.jpg");
  assert.deepEqual([...result.image.attachment], [1, 2, 3]);
  assert.deepEqual(calls, [
    "https://api.some-random-api.com/animal/cat",
    "https://images.example.net/example.jpeg",
  ]);
});

test("text commands return a string without any network call", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("text commands must not fetch");
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  for (const name of [
    "compliment",
    "fortune",
    "funfact",
    "pizzaidea",
    "lifetruth",
    "thought",
  ]) {
    const text = await commandRegistry[name]();
    assert.equal(typeof text, "string");
    assert.ok(text.length > 0, name);
  }
});

function mockFoxFetch(t, { apiOk }) {
  const originalFetch = globalThis.fetch;
  const originalRandom = Math.random;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Math.random = originalRandom;
  });
  Math.random = () => 0.1; // pick the randomfox image
  const calls = [];
  globalThis.fetch = async (url) => {
    url = String(url);
    calls.push(url);
    if (url.includes("some-random-api")) {
      return apiOk
        ? Response.json({ image: "https://images.example.net/a.jpg", fact: "Foxes bark." })
        : new Response("", { status: 503 });
    }
    if (url.includes("randomfox.ca/floof")) {
      return Response.json({ image: "https://randomfox.ca/images/1.jpg" });
    }
    return new Response(new Uint8Array([1]), {
      headers: { "content-type": "image/jpeg", "content-length": "1" },
    });
  };
  return calls;
}

test("fox keeps the fact from some-random-api and can use randomfox's image", async (t) => {
  const calls = mockFoxFetch(t, { apiOk: true });
  const result = await commandRegistry.fox();
  assert.equal(result.text, "Foxes bark.");
  assert.equal(calls.at(-1), "https://randomfox.ca/images/1.jpg");
});

test("fox still works with an emoji when some-random-api is down", async (t) => {
  mockFoxFetch(t, { apiOk: false });
  assert.equal((await commandRegistry.fox()).text, "🦊");
});
