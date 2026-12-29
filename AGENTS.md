# Agent Guidelines

Bundle-specific rules for `@miorin/dsh-draft-glossary`, supplementing the enclosing workspace `AGENTS.md`,
`AGENTS.local.md`, `plugins/AGENTS.md`, and `.agents/skills/`.

## Scope

This bundle checks drafts locally against the bundled offline base glossary
and user-enabled `.dsh/glossary-extract/plan.json` files listed in `Config.paths`.
Keep transcription, glossary extraction, and model requests outside the bundle.
See [integration](docs/INTEGRATION.md).

## Documentation and locales

- Read [DESIGN.md](DESIGN.md) before changing product behavior, and index implementation notes
  and verification records in [docs/README.md](docs/README.md).
- Screenshots are defined in `scripts/shots.mts`; refresh them with `npx @miorin/dsh-plugin-shots --write`.
