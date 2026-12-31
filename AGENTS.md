# Agent Guidelines

Bundle-specific rules for `@miorin/dsh-draft-glossary`, supplementing the enclosing workspace `AGENTS.md`,
`AGENTS.local.md`, `plugins/AGENTS.md`, and `.agents/skills/`.

## Scope

This bundle checks drafts locally against the bundled offline base glossary
and project files at `.dsh/glossary-extract/plan.json`.
Resolve `Config.sharing` by workspace ID and physical directory.
Keep outgoing grants independent of each workspace’s choice to receive shared glossaries.
Read legacy `Config.paths` only when `Config.sharing` is absent.
Keep unresolved paths in `sharing.pending`. Listing workspaces must not load unapproved plans.
Keep sharing decisions in the settings flow. A plan cannot grant itself access to other workspaces.
Keep transcription, glossary extraction, and model requests outside the bundle.
See [integration](docs/INTEGRATION.md).

## Documentation and locales

- Read [DESIGN.md](DESIGN.md) before changing product behavior, and index implementation notes
  and verification records in [docs/README.md](docs/README.md).
- Screenshots are defined in `scripts/shots.mts`; refresh them with `npx @miorin/dsh-plugin-shots --write`.
