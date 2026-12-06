// Bazaar search fallback: when parseIntent can't turn a request into an order (a typo,
// "one ether", "3.2k"), a language model rewrites the request in the canonical form the
// parser reads, and the parser reads it again. The model never makes the order: amounts,
// prices and tokens still come from parseIntent, and the buyer confirms the draft before
// signing anything.
//
// Pure module: no server or React imports, so it runs under node --test.

import { EXAMPLES, isSupported, type Intent } from "./bazaar.ts";

/** Longest request sent to the model. */
export const MAX_REWRITE_INPUT = 300;
/** Longest rewrite accepted back. */
const MAX_REWRITE_OUTPUT = 200;

/** Ask the model only when the request is a job we can do but the parser couldn't make an order of it. */
export const needsRewrite = (intent: Intent) => !intent.draft && isSupported(intent.service);

export const REWRITE_INSTRUCTIONS = `You rewrite requests typed into a trading-agent marketplace's search box so that a strict parser can read them.

The marketplace can do two jobs:
1. Limit-order swaps between ETH and USDC at a price in USDC per ETH, before a deadline. Forms:
   "Swap <amount> ETH to USDC at <price> or better within <deadline>"
   "Swap <amount> USDC to ETH at <price> or better within <deadline>"
   "Buy <amount> ETH with USDC at <price> or better within <deadline>"
2. Earning yield on USDC in a vault, before a deadline. Form:
   "Earn yield on <amount> USDC in the best vault within <deadline>"

Examples of the exact output style:
${EXAMPLES.map((e) => `- ${e}`).join("\n")}

Rules:
- Fix typos and synonyms: "yeild" means yield, "ether"/"eth"/"Ξ" mean ETH, "dollars"/"usd"/"$" mean USDC, "sell X ETH" means swap X ETH to USDC.
- Write numbers as digits: "one" is 1, "half" is 0.5, "3.2k" is 3,200, "1.5k" is 1,500.
- Deadlines look like "within 30 minutes", "within 24 hours", "within 3 days", "within 1 week". Leave the deadline out if the request gives none.
- Never invent an amount, a price or a deadline the request doesn't give. If one is missing, leave that part out of the sentence.
- Only ETH and USDC exist. Keep any other token name as written.
- Reply with the one rewritten sentence and nothing else: no quotes, no explanation.
- If the request isn't about swapping ETH/USDC or earning yield, reply with exactly NONE.`;

/**
 * The lowest reasoning effort a model accepts, so a short rewrite doesn't spend its token
 * cap on thinking: "none" on GPT-5.1 and later, "minimal" on the first GPT-5 models,
 * undefined for models without reasoning (they reject the parameter).
 */
export function reasoningEffortFor(model: string): "none" | "minimal" | undefined {
  const id = model.replace(/^openai\//, "");
  if (/^gpt-(5\.\d|[6-9])/.test(id)) return "none";
  if (/^gpt-5(-|$)/.test(id)) return "minimal";
  return undefined;
}

/** The model's reply as a single request line, or null when it gave none or something unusable. */
export function cleanRewrite(reply: string | null | undefined): string | null {
  const line = (reply ?? "").trim().split(/\r?\n/)[0].trim().replace(/^["'“”]+|["'“”]+$/g, "").trim();
  if (!line || /^none\.?$/i.test(line) || line.length > MAX_REWRITE_OUTPUT) return null;
  return line;
}
