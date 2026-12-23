import type { OpenUiStatus } from "@/lib/tauri"

/** A place Cody can get its answers from. */
export interface AiProvider {
  id: string
  label: string
  description: string
  provider: OpenUiStatus["provider"]
  baseUrl?: string
  model?: string
  /** Shown under the fields. */
  note?: string
}

const SERVER: AiProvider = {
  id: "server",
  label: "Your own server",
  description: "llama-server, LM Studio, Ollama or anything else that speaks the OpenAI API",
  provider: "direct",
  baseUrl: "http://127.0.0.1:8080/v1",
  model: "qwen2.5-coder",
  note: "llama-server listens on port 8080, LM Studio on 1234, Ollama on 11434 and Hermes on 8642.",
}

export const PROVIDERS: AiProvider[] = [
  {
    id: "router",
    label: "A provider, with your key",
    description: "OpenAI, Anthropic, Gemini, OpenRouter and many more",
    provider: "router",
  },
  SERVER,
  {
    id: "demo",
    label: "No model",
    description: "Ready-made answers from the project's own data. Works offline",
    provider: "demo",
  },
]

/** The choice behind the saved settings. */
export function providerInUse({ provider }: Pick<OpenUiStatus, "provider">): AiProvider {
  return PROVIDERS.find((p) => p.provider === provider) ?? SERVER
}
