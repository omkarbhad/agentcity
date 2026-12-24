// FAQ content, shared by the FAQ section and the FAQPage schema. Every answer is checked against the code.
export const FAQ = [
  {
    q: "Does my code leave my computer?",
    a: "Not by default. Repositories are downloaded to your computer and analyzed there. Only if you set up a cloud model for the AI assistant or translation does the text they work on go to that provider.",
  },
  {
    q: "Which languages does it understand?",
    a: "31, among them TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby, PHP, Swift, Kotlin, Scala, Dart and Zig.",
  },
  {
    q: "Can I analyze private repositories?",
    a: "Yes. Connect GitHub and they appear in your list, or pick a folder on your disk. The access token stays in the keychain of your system.",
  },
  {
    q: "How large a repository can it open?",
    a: "As large as the Linux kernel, with 85,000 files. Large repositories load folder by folder, so you can look around while the rest appears.",
  },
  {
    q: "Do I need a fast graphics card?",
    a: "No. Agentcity lowers the sharpness when drawing is slow. On a Windows laptop with two graphics cards it uses the faster one if the laptop is plugged in when you start the app.",
  },
  {
    q: "Which platforms are supported?",
    a: "macOS 11 or newer on Apple silicon and Intel. Windows on x64, ARM64 and 32-bit x86. Linux on x64 and ARM64, from Ubuntu 22.04 on.",
  },
  {
    q: "Why does my computer warn me the first time?",
    a: "The app is not notarized by Apple or signed for Windows yet. On macOS, click Done, then Open Anyway in System Settings, Privacy & Security. On Windows, click More info, then Run anyway. If Smart App Control is on, Windows 11 blocks the app and offers no such button.",
  },
  {
    q: "How can I check a download is genuine?",
    a: "GitHub signs a record that every release file was built from this repository. Check it with: gh attestation verify <file> --repo omkarbhad/agentcity",
  },
  {
    q: "What happened to Codecity?",
    a: "It is the old name of Agentcity. Old links still work, and your saved cities stay where they are.",
  },
] as const
