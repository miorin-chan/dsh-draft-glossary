// Bundled schema constructors from @deepseek-ai/schemastery 3.21.0, src/index.ts.
import Schema from '@deepseek-ai/schemastery'

export const Config = Schema.object({
  baseEnabled: Schema.boolean().default(true).volatile(),
  paths: Schema.array(Schema.string()).default([]).volatile(),
})

export { registerGlossary as apply } from '../lib/glossary-host.js'
