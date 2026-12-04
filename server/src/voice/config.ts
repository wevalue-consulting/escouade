export type VoiceConfig = {
  provider: "openai-realtime" | "xai-realtime";
  model: string;
  apiKey: string;
  voice: string;
  /**
   * Escouade : l'endpoint de la voix en direct au protocole OpenAI, tel que l'exploitant l'a écrit
   * dans `VOICE_BASE_URL` (par exemple `https://api.openai.com/v1`). Présent pour `openai-realtime`
   * seulement ; xAI est nommé par `VOICE_PROVIDER=xai-realtime` lui-même.
   */
  baseUrl?: string;
};

/** Live voice is separately opted in; chat and dictation credentials never enable it. */
export function voiceConfig(
  environment: Record<string, string | undefined>,
): VoiceConfig | undefined {
  const provider = environment.VOICE_PROVIDER?.trim();
  const model = environment.VOICE_MODEL?.trim();
  const apiKey = environment.VOICE_API_KEY?.trim();
  const voice = environment.VOICE_NAME?.trim();
  const baseUrl = environment.VOICE_BASE_URL?.trim();
  if (!provider && !model && !apiKey && !voice && !baseUrl) return undefined;
  if (provider !== "openai-realtime" && provider !== "xai-realtime") {
    throw new Error("VOICE_PROVIDER must be openai-realtime or xai-realtime.");
  }
  if (!model || !apiKey) {
    throw new Error("VOICE_MODEL and VOICE_API_KEY are required.");
  }
  if (provider === "xai-realtime")
    return { provider, model, apiKey, voice: voice || "ara" };
  /*
   * Escouade : jamais d'adresse implicite. « openai » nomme ici un protocole, comme dans
   * BOT_PROVIDER=openai qui sert à Albert : sans adresse écrite, la voix et sa clé partaient chez
   * OpenAI quel que soit OPENAI_BASE_URL. Ni OPENAI_BASE_URL ne sert de repli : la clé de la voix
   * partirait chez la passerelle du chat.
   */
  if (!baseUrl || !/^https?:\/\/[^/]/.test(baseUrl)) {
    throw new Error(
      "VOICE_BASE_URL is required for openai-realtime, as an http(s) address: write https://api.openai.com/v1 to use OpenAI.",
    );
  }
  return {
    provider,
    model,
    apiKey,
    voice: voice || "marin",
    baseUrl: baseUrl.replace(/\/+$/, ""),
  };
}
