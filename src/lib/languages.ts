/** Languages a file can be translated into. The code names the copy, as in "README.es.md". */
export const LANGUAGES = [
  { name: "English", code: "en" },
  { name: "Spanish", code: "es" },
  { name: "French", code: "fr" },
  { name: "German", code: "de" },
  { name: "Portuguese (Brazil)", code: "pt-BR" },
  { name: "Italian", code: "it" },
  { name: "Hindi", code: "hi" },
  { name: "Marathi", code: "mr" },
  { name: "Chinese (Simplified)", code: "zh-CN" },
  { name: "Japanese", code: "ja" },
  { name: "Korean", code: "ko" },
  { name: "Russian", code: "ru" },
  { name: "Arabic", code: "ar" },
  { name: "Turkish", code: "tr" },
  { name: "Indonesian", code: "id" },
  { name: "Vietnamese", code: "vi" },
] as const

export type Language = (typeof LANGUAGES)[number]

export const findLanguage = (code: string): Language | undefined => LANGUAGES.find((language) => language.code === code)
