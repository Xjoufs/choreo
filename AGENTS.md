# Project workflow

Before changing this repository, read [docs/development-workflow.md](docs/development-workflow.md). It is the single source of truth for development steps, acceptance boundaries, verification commands, and evidence recording.

- For how the code is organised, read [docs/architecture.md](docs/architecture.md) (one page). The rules of each pipeline step and their reasons are in [docs/algorithms/](docs/algorithms/); update the matching file in the same commit when you change a step.
- Directory layering, import cycles, the route list, banned packages and unused exports are enforced by `tests/architecture.test.mjs`; its lists of known violations may only get shorter. Why: [docs/adr/0001-layers-and-enforcement.md](docs/adr/0001-layers-and-enforcement.md).
- Inspect the working tree and affected call chain before editing; preserve unrelated changes.
- Follow the six steps and run the checks required for the change in the command table.
- Record actual results and evidence at the top of this month's file in [docs/verification-log/](docs/verification-log/). Keep unexecuted browser and physical-iPhone checks explicitly unverified.
