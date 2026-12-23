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

export const PROVIDERS: AiProvider[] = [
  {
    id: "server",
    label: "Your own server",
    description: "llama-server, LM Studio, Ollama or anything else that speaks the OpenAI API",
    provider: "direct",
    baseUrl: "http://127.0.0.1:8080/v1",
    model: "qwen2.5-coder",
    note: "llama-server listens on port 8080, LM Studio on 1234 and Ollama on 11434.",
  },
  {
    id: "gemini",
    label: "Gemini",
    description: "Google's API, with your key",
    provider: "direct",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
  },
  {
    id: "gateway",
    label: "OpenUI Gateway",
    description: "One key from thesys.dev for 15 and more providers",
    provider: "gateway",
  },
  {
    id: "qwen",
    label: "Qwen Cloud",
    description: "Alibaba's API. Uses the key in your Hermes settings if there is one",
    provider: "direct",
    baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1",
    model: "qwen3.8-flash",
  },
  {
    id: "hermes",
    label: "Hermes",
    description: "The Hermes agent running on this computer",
    provider: "direct",
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
  },
  {
    id: "router",
    label: "Another provider",
    description: "OpenAI, Anthropic, Mistral, Groq, OpenRouter, Amazon Bedrock and many more, with your own key",
    provider: "router",
  },
  {
    id: "demo",
    label: "No model",
    description: "Ready-made answers from the project's own data. Works offline",
    provider: "demo",
  },
]

const host = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return ""
  }
}

/** The provider behind the saved settings. */
export function providerInUse({ provider, baseUrl }: Pick<OpenUiStatus, "provider" | "baseUrl">): AiProvider {
  return (
    PROVIDERS.find((p) => p.provider === provider && (provider !== "direct" || host(p.baseUrl!) === host(baseUrl))) ??
    PROVIDERS[0]
  )
}
