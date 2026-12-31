// Bundled schema constructors from @deepseek-ai/schemastery 3.21.0, src/index.ts.
import Schema from '@deepseek-ai/schemastery'

const grant = Schema.object({
  workspaceId: Schema.string().required(),
  path: Schema.string().required(),
  scope: Schema.union(['local', 'shared']).required(),
}).required()

// Leave the versioned value absent until the first explicit save. A bare
// object schema would construct a default object and shadow existing paths.
const sharing = Schema.union([Schema.object({
  version: Schema.const(1).required(),
  grants: Schema.array(grant).required(),
  isolated: Schema.array(Schema.string()).required(),
  external: Schema.array(Schema.string()).required(),
  pending: Schema.array(Schema.string()).required(),
  desktop: Schema.union([Schema.object({
    enabled: Schema.boolean().required(),
    exceptions: Schema.array(Schema.string().required()).required(),
  })]),
})])

export const Config = Schema.object({
  baseEnabled: Schema.boolean().default(true).volatile(),
  paths: Schema.array(Schema.string()).default([]).volatile(),
  sharing: sharing.volatile(),
})

export { registerGlossary as apply } from '../lib/glossary-host.js'
