import { randomInt } from "node:crypto";

export const pick = (list) => list[randomInt(list.length)];

/** `NdM` with optional +/- modifier, e.g. `d20`, `3d6+2`. */
export function rollDice(input = "d6") {
  const m = /^(\d{1,2})?d(\d{1,4})([+-]\d{1,4})?$/i.exec(String(input).trim());
  const count = m ? Number(m[1] ?? 1) : 0;
  const sides = m ? Number(m[2]) : 0;
  if (!m || count < 1 || count > 20 || sides < 2 || sides > 1000) {
    return {
      error: "Use `NdM` like `d20` or `3d6+2` (1-20 dice, 2-1000 sides).",
    };
  }
  const mod = Number(m[3] ?? 0);
  const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
  const total = rolls.reduce((a, b) => a + b, 0) + mod;
  const detail = count > 1 || mod ? ` (${rolls.join(" + ")}${m[3] ?? ""})` : "";
  return { success: `🎲 **${total}**${detail}` };
}

/** Picks one of several options separated by `,` or `|`. */
export function choose(input) {
  const options = String(input ?? "")
    .split(/[,|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (options.length < 2 || options.length > 25) {
    return {
      error: "Give 2-25 options separated by commas, e.g. `pizza, tacos`.",
    };
  }
  return { success: `I choose **${pick(options)}**.` };
}

const EIGHT_BALL = [
  "It is certain.",
  "It is decidedly so.",
  "Without a doubt.",
  "Yes, definitely.",
  "You may rely on it.",
  "As I see it, yes.",
  "Most likely.",
  "Outlook good.",
  "Yes.",
  "Signs point to yes.",
  "Reply hazy, try again.",
  "Ask again later.",
  "Better not tell you now.",
  "Cannot predict now.",
  "Concentrate and ask again.",
  "Don't count on it.",
  "My reply is no.",
  "My sources say no.",
  "Outlook not so good.",
  "Very doubtful.",
];

export function eightBall(question) {
  return { success: `**${question}**\n🎱 ${pick(EIGHT_BALL)}` };
}
