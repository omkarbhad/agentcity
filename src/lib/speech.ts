import { createSpeech, isTauri } from "@/lib/tauri"

export interface SpeechSettings {
  /** The voices of the operating system, the provider that Cody uses, or a speech server with its own address. */
  source: "computer" | "provider" | "server"
  rate: number
  /** The `voiceURI` of a voice of the operating system. Empty: its own choice. */
  systemVoice: string
  provider: { model: string; voice: string }
  server: { url: string; model: string; voice: string }
}

/** The text without what makes no sense when spoken. Every line is a pause. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "\ncode block.\n")
    .replace(/<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/gi, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(#{1,6}[ \t]+|[-+*][ \t]+|>[ \t]?)+/gm, "")
    .replace(/^[-=|: \t]+$/gm, "")
    .replace(/[*_~>#|]+/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n\s*/g, "\n")
    .trim()
}

function* sentences(text: string): Generator<string> {
  for (const line of text.split("\n")) {
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(line)) yield segment
    yield "\n"
  }
}

/** Pieces to speak one after another, cut at sentences. The first is short, so the voice starts soon. */
export function speechPieces(text: string, limit = 600): string[] {
  const pieces: string[] = []
  let piece = ""
  const flush = () => {
    if (/[\p{L}\p{N}]/u.test(piece)) pieces.push(piece.trim())
    piece = ""
  }
  for (const sentence of sentences(text)) {
    for (let rest = sentence; rest; ) {
      const room = pieces.length === 0 ? Math.min(limit, 200) : limit
      if (piece.length + rest.length <= room) {
        piece += rest
        break
      }
      if (piece) {
        flush()
        continue
      }
      // One sentence longer than a piece: cut at a space.
      const space = rest.lastIndexOf(" ", room)
      const at = space > 0 ? space : room
      piece = rest.slice(0, at)
      rest = rest.slice(at)
      flush()
    }
  }
  flush()
  return pieces
}

interface Listener {
  /** The first word is heard. */
  onStart: () => void
  /** Read to the end, or stopped by someone else who reads. */
  onEnd: () => void
  onError: (message: string) => void
}

/** Ends what is being read now: there is one voice at a time in the whole app. */
let endCurrent: (() => void) | null = null

/** Reads `text` aloud and returns what stops it. */
export function readAloud(text: string, speech: SpeechSettings, { onStart, onEnd, onError }: Listener): () => void {
  endCurrent?.()
  let over = false
  let silence = () => {}
  const stop = () => {
    if (over) return
    over = true
    if (endCurrent === end) endCurrent = null
    silence()
  }
  const end = () => {
    if (over) return
    stop()
    onEnd()
  }
  const fail = (err: unknown) => {
    if (over) return
    stop()
    onError(err instanceof Error && err.message ? err.message.replace(/ \(-?\d+\)$/, "") : "It could not be read aloud.")
  }
  endCurrent = end

  const clean = cleanForSpeech(text)
  if (speech.source === "computer" || !isTauri()) {
    const synth = window.speechSynthesis
    silence = () => synth.cancel()
    synth.cancel()
    const voice = synth.getVoices().find((v) => v.voiceURI === speech.systemVoice)
    // Kept until the end: a browser may drop an utterance nobody holds, and its events with it.
    const lines = speechPieces(clean).map((piece) => new SpeechSynthesisUtterance(piece))
    lines.forEach((line, i) => {
      if (voice) {
        line.voice = voice
        line.lang = voice.lang
      }
      line.rate = speech.rate
      line.onerror = () => fail(new Error("The voice of this computer stopped."))
      if (i === 0) line.onstart = onStart
      if (i === lines.length - 1) line.onend = () => lines.length && end()
      synth.speak(line)
    })
    if (lines.length === 0) queueMicrotask(end)
    return stop
  }

  const { model, voice } = speech[speech.source]
  const server = speech.source === "server" ? speech.server.url : undefined
  // Orpheus speaks short lines only.
  const pieces = speechPieces(clean, /orpheus/i.test(model) ? 200 : 600)
  const audio = new Audio()
  silence = () => {
    audio.pause()
    audio.removeAttribute("src")
  }
  const fetchPiece = (i: number) => {
    const sound = i < pieces.length ? createSpeech({ text: pieces[i], server, model, voice }) : null
    // A failure is told when its turn comes, or never when the reader stops before.
    sound?.catch(() => {})
    return sound
  }
  const play = (src: string) =>
    new Promise<void>((resolve, reject) => {
      audio.onended = () => resolve()
      audio.onerror = () => reject(new Error("The sound the server sent cannot be played."))
      audio.src = src
      audio.playbackRate = speech.rate
      audio.play().catch(reject)
    })
  void (async () => {
    let next = fetchPiece(0)
    for (let i = 0; next; i++) {
      const src = await next
      if (over) return
      // The next piece is made while this one is heard. Nothing further is asked for.
      next = fetchPiece(i + 1)
      if (i === 0) onStart()
      await play(src)
      if (over) return
    }
    end()
  })().catch(fail)
  return stop
}
