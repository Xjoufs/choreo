# Project workflow

Before changing this repository, read [the fixed development workflow](docs/development-workflow.html). It is the single source of truth for development steps, acceptance boundaries, verification commands, and evidence recording.

- For how the code is organised (pipeline, directories, vocabulary, traps), read [docs/architecture.md](docs/architecture.md); update it in the same commit when you change one of its six pipeline steps.
- Directory layering, import cycles, the route list, banned packages and unused exports are enforced by `tests/architecture.test.mjs`; its lists of known violations may only get shorter.
- Inspect the working tree and affected call chain before editing; preserve unrelated changes.
- Follow the six steps and run the checks required for the change in the HTML command matrix.
- Record actual results and evidence in the HTML's latest verification section. Keep unexecuted browser and physical-iPhone checks explicitly unverified.
