# Security policy

## Supported versions

Security fixes go into the latest release. The app offers a new version in
its sidebar; you can also take it from the
[releases page](https://github.com/omkarbhad/agentcity/releases/latest).

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub security advisories](https://github.com/omkarbhad/agentcity/security/advisories/new).

## What Agentcity does with your code

Analysis runs on your machine. Local folders are read in place; GitHub
repositories are downloaded to a local cache. The GitHub token from sign-in is
kept in the operating system keychain.

For a local project the app runs your own Git, as your terminal does. It turns
off the repository's hooks and file watcher unless you commit, but filters set in
its `.git/config`, such as Git LFS, still run. A clone never brings that file
along; a copied or unzipped folder can, so look at it first if you do not trust
where the folder came from.

The app keeps its last 200 errors and a log of what it did in two files on your
machine and sends them nowhere. Settings → Diagnostics shows the errors, clears
them, and copies them if you want to add them to a bug report. The log names the
projects you open, so read it before you share it. Tokens and the path of your
home folder are taken out before anything is saved.

The AI assistant and Markdown translation are optional. If you set them up with
a cloud provider, they send your messages and the text or code they work on to
that provider. With a local model, nothing leaves your machine.
