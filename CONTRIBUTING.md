# Contributing to Tasq Studio

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with the bug report form. The most useful things to include: your Windows version, the Tasq
Studio version (Settings › About), whether it ran as administrator, what you did, what you expected, and
what happened instead. For a wrong number, say which process or graph and what Windows Task Manager shows.

## Working on the code

See [README.md](README.md#build-it-yourself) for the tools and commands. In short:

- `npm run tauri dev` runs the app with live reload.
- `npm run dev` runs only the interface in a browser, against a mock backend (`src/lib/mock.ts`). Keep the
  mock in step when you add a command.
- `npm test` and `cd src-tauri && cargo test` run the tests; CI runs them, the TypeScript check and a
  release build on every pull request.

A few habits the code follows:

- **Stay light.** Tasq Studio is meant to be left open. Read the system once per tick on the sampler thread,
  look up what never changes once, send the interface only what changed, and measure what you add
  (`cargo test --release sample_cost -- --ignored --nocapture`).
- **Numbers must match Windows.** Say in a column's tooltip exactly what it counts.
- **Never hit the wrong process.** Every action names a process by PID and start time.
- Interface text is plain and specific, and goes through `t()`: add the German, Spanish and French in
  `src/lib/de.ts`, `es.ts` and `fr.ts` (`npm test` lists what's missing).

## Pull requests

Keep them focused, describe what changed and why, and add a line to the top of CHANGELOG.md for anything a
user would notice.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
