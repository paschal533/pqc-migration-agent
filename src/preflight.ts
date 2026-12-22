// A free check before a paid run: can we reach the API with this key and model?
//
// Looking up the model costs nothing, and it turns "every case failed with an
// auth error" into one clear message before anything runs.

import Anthropic from "@anthropic-ai/sdk";

const HOW =
  "Put the line ANTHROPIC_API_KEY=<your key> in a .env file in this folder and start the command with " +
  "npx tsx --env-file=.env, or set the variable in your terminal first.";

export async function checkApiAccess(client: Anthropic, model: string): Promise<void> {
  if (process.env.ANTHROPIC_API_KEY !== undefined && process.env.ANTHROPIC_API_KEY.trim() === "") {
    throw new Error(`ANTHROPIC_API_KEY is set but empty. ${HOW}`);
  }
  try {
    await client.models.retrieve(model);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error(`The API refused the key (401). Check that it is a Console API key and copied in full. ${HOW}`);
    }
    if (err instanceof Anthropic.PermissionDeniedError) {
      throw new Error("The key works but has no access to this model or workspace (403).");
    }
    if (err instanceof Anthropic.NotFoundError) {
      throw new Error(`The API doesn't know the model "${model}". Check the --model value.`);
    }
    if (err instanceof Anthropic.APIConnectionError) {
      throw new Error("Couldn't reach the API. Check your internet connection.");
    }
    if (err instanceof Error && /resolve authentication/i.test(err.message)) {
      throw new Error(`No API key found. ${HOW}`);
    }
    throw err;
  }
}
