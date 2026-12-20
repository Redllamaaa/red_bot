import compliments from "./data/compliments.json" with { type: "json" };
import fortunes from "./data/fortunes.json" with { type: "json" };
import funfacts from "./data/funfacts.json" with { type: "json" };
import pizzaideas from "./data/pizzaideas.json" with { type: "json" };
import lifetruths from "./data/lifetruths.json" with { type: "json" };
import thoughts from "./data/thoughts.json" with { type: "json" };
import { pick } from "./utilities.js";

// Text lists come from github.com/LakhindarPal/my-fun-api (MIT, see
// data/LICENSE-my-fun-api); no network call, so they can't time out.

const FUN_API_TIMEOUT_MS = 8000;
const MAX_ANIMAL_IMAGE_BYTES = 8 * 1024 * 1024;

async function fetchJson(url, label) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FUN_API_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${label} API returned ${res.status}`);
    return await res.json();
  } catch (err) {
    if (err.name === "TimeoutError") {
      throw new Error(`${label} API timed out after ${FUN_API_TIMEOUT_MS}ms`);
    }
    throw err;
  }
}

// Returns { text, image } instead of a plain string; runFunCommand knows
// how to handle both shapes.
async function fetchAnimal(animal) {
  const data = await fetchJson(
    `https://api.some-random-api.com/animal/${animal}`,
    animal,
  );
  if (typeof data?.image !== "string" || typeof data?.fact !== "string") {
    throw new Error(`${animal} API returned an unexpected response shape`);
  }
  return downloadImage(data.image, animal, data.fact);
}

// randomfox.ca only has images, so fox facts still come from some-random-api
// and the picture is randomly from either site.
async function fetchFox() {
  const [api, alt] = await Promise.allSettled([
    fetchJson("https://api.some-random-api.com/animal/fox", "fox"),
    fetchJson("https://randomfox.ca/floof/", "fox").then((d) => d.image),
  ]);
  const data = api.status === "fulfilled" ? api.value : null;
  const hasApi = typeof data?.image === "string" && typeof data?.fact === "string";
  if (!hasApi && alt.status !== "fulfilled") {
    throw new Error("both fox APIs failed");
  }
  // ponytail: if some-random-api is down we post the randomfox image with a 🦊 and no fact
  const useAlt = alt.status === "fulfilled" && (!hasApi || Math.random() < 0.5);
  return downloadImage(
    useAlt ? alt.value : data.image,
    "fox",
    hasApi ? data.fact : "🦊",
  );
}

async function downloadImage(url, animal, text) {
  const imageUrl = new URL(url);
  if (imageUrl.protocol !== "https:" || imageUrl.username || imageUrl.password) {
    throw new Error(`${animal} API returned an unsupported image URL`);
  }

  try {
    const response = await fetch(imageUrl, {
      signal: AbortSignal.timeout(FUN_API_TIMEOUT_MS),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`${animal} image returned ${response.status}`);
    const mime = response.headers.get("content-type")?.split(";")[0];
    const extension = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/gif": "gif",
      "image/webp": "webp",
    }[mime];
    const length = Number(response.headers.get("content-length"));
    if (!extension || (length && length > MAX_ANIMAL_IMAGE_BYTES)) {
      throw new Error(`${animal} image had an unsupported type or size`);
    }
    const attachment = Buffer.from(await response.arrayBuffer());
    if (attachment.length > MAX_ANIMAL_IMAGE_BYTES) {
      throw new Error(`${animal} image exceeded the size limit`);
    }
    return {
      text,
      image: { attachment, name: `animal.${extension}` },
    };
  } catch (err) {
    if (err.name === "TimeoutError") throw new Error(`${animal} image timed out`);
    throw err;
  }
}

const text = (name, list, title) => [name, { run: () => pick(list), title }];

const animal = (name) => {
  const label = name.replace("_", " ");
  const title = label.replace(/\b\w/g, (c) => c.toUpperCase());
  return [
    name,
    {
      run: () => (name === "fox" ? fetchFox() : fetchAnimal(name)),
      title: `Random ${title} Picture & Fact`,
    },
  ];
};

const ANIMALS = [
  "fox", "cat", "birb", "panda", "red_panda", "raccoon",
  "koala", "kangaroo", "whale", "dog", "bird",
];

/** name -> { run, title }: the one place a fun command is defined. */
export const funCommands = Object.fromEntries([
  text("compliment", compliments, "Compliment"),
  text("fortune", fortunes, "Fortune"),
  text("funfact", funfacts, "Fun Fact"),
  text("pizzaidea", pizzaideas, "Pizza Idea"),
  text("lifetruth", lifetruths, "Life Truth"),
  text("thought", thoughts, "Thought"),
  ...ANIMALS.map(animal),
]);

export const commandRegistry = Object.fromEntries(
  Object.entries(funCommands).map(([name, { run }]) => [name, run]),
);

const toChoices = (names) =>
  names.map((name) => ({ name: name.replace("_", " "), value: name }));

export const commandChoices = toChoices(Object.keys(commandRegistry));
export const animalChoices = toChoices(ANIMALS);
export const funChoices = toChoices(
  Object.keys(commandRegistry).filter((name) => !ANIMALS.includes(name)),
);

/**
 * Runs a fun command by name and normalizes the result to { success } or
 * { error }. Both dispatch.js (interactive `/compliment` etc.) and
 * discord.js (a repeating reminder configured to run a command) need this
 * exact "call it, catch it, log it, give the user a friendly message"
 * behavior — this is the one place that owns it.
 */
export async function runFunCommand(commandName) {
  const fn = commandRegistry[commandName];
  if (!fn) {
    return { error: `Unknown command \`${commandName}\`.` };
  }
  try {
    const result = await fn();
    if (result && typeof result === "object") {
      return { success: result.text, image: result.image };
    }
    return { success: result };
  } catch (err) {
    console.error(`${commandName} fetch failed:`, err.message);
    return {
      error: `Couldn't fetch that right now, try again in a bit!`,
    };
  }
}
