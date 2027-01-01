# Draft glossary

[中文](README.zh.md)

Check terminology locally as you type, paste, or dictate.
You choose which draft suggestions to apply.

## Getting started

Check drafts in the native DeepSeek Harness composer, ACP, Sideby Note and the **Desktop input** floating editor.
No microphone, speech plugin, or model is required.

This source checkout uses the unreleased `@miorin/text-morphisms` component.
Build it first with `pnpm --dir ../../packages/text-morphisms install --frozen-lockfile`.
The packaged plugin includes the component.

Run `pnpm install` in the source checkout to build, then add this directory
from **Plugins** > **Add plugin** (or via `install_bundle`).
The plugin appears as **Draft glossary**.

## Reviewing a draft

In a native conversation, ACP, Sideby Note, or **Desktop input**, type `check the project on github`.
The input box stays completely unchanged while you type (no underlines or hover popovers).
When local term or spaced-acronym suggestions exist, a compact `A✓` button appears proactively
in the toolbar beside the microphone control (hover to see the suggestion count).

Click `A✓` to open the shared in-place comparison directly over the editor:
- High-confidence fixes (capitalization and standard acronyms like `A P I → API`) are written immediately
  and shown in green.
- Aliases stay untouched with a dashed underline until you click them.
- Hover or focus any marked span to see the alternate spelling and its source.
- Press `Esc`, click `✓`, click plain text, keep typing, or press `Enter` to send to close the overlay
  and keep what is displayed.
- Use `↩ / ↪` (or `Cmd/Ctrl+Z`) to revert or reapply everything.
  Unadopted aliases stay quiet until you edit them again.
  Adopted changes share the same **Compare with the original** ledger as dictation and selection refinement.

## Enable your first workspace glossary

Open **Plugins** > **Draft glossary**. The **Base glossary** is on by default.
Its 845 offline rules cover the `github` example above.

1. Use `glossary-extract` to prepare `.dsh/glossary-extract/plan.json` in a workspace folder.
   If the file does not exist, you can create it with `{"rules":[{"from":"orbitdocs","to":"OrbitDocs"}]}`.
2. Under **Workspace glossaries**, find the workspace and click **Manage**.
   Check the full path and choose **This workspace only**.
   Review the rule and example counts, especially any rules authorized for automatic dictation correction.
   Each new folder starts **Off**.
   The plugin checks a new glossary only when you select it.
3. Click **Confirm changes**, then try a term in a draft in that workspace.
   With the sample file, type `orbitdocs` to check the `OrbitDocs` suggestion and its source.
   Changes save individually. **Done** closes the view.
   The plugin reads the original file without copying it and picks up edits on the next check.

## Sharing and receiving glossaries

Choose **Share globally**, check the path and click **Confirm global sharing**.
**Desktop input** and workspaces that receive shared glossaries can now match terms
and retrieve examples from this folder.
If [desktop dictation corrections](#correcting-dictation-automatically) are on,
sharing also makes the folder’s approved corrections available for new desktop dictation.
**Future edits to the glossary are shared too.** If you separately enable the relevant references
in **Dictation refinement**, that step may send matches to the selected model.
Sharing leaves model settings and recognition hints unchanged.
Revoking access affects future operations and cannot recall requests already sent.

- **Receive shared glossaries** is on by default.
  Turn it off to use only local sources and the base glossary if enabled.
  This also excludes future shared sources.
  It leaves outgoing shares and desktop access unchanged.
- Choose **Stop sharing, keep in this workspace** to withdraw this grant, or **Off** to remove direct access too.
  If another source shares the folder and this workspace accepts it, you may still see suggestions.
  Removing the folder from a workspace or deleting the workspace ends the corresponding grant.
  Files stay on disk.
- To share independently, enter the path under **Standalone shared folders**, click **Add folder** and confirm.
  The folder stays shared even after workspace deletion until you choose **Stop sharing** there.
- In **View active sources**, switch between a workspace and **Desktop and global**
  to see sources, conflicts and reasons for pauses.
  Local rules take priority over shared rules and the base glossary.
  Conflicting targets at the same priority block automatic selection.
  The preview sends no text.

Sharing does not grant other workspaces permission to apply dictation corrections automatically.
For newly shared folders, suppression rules and `selected` vocabulary stay local.
All local folders together can supply up to 8 vocabulary items and 2 `pinned` examples.
Extra pinned examples and shared examples can be retrieved by relevance only, up to 3 per search.
A brand with identical `from` and `to` values and `allowCollision: true` can be included without a casing rule.

## Review legacy folders after upgrading

If you see **Legacy folders to review**, click **Review legacy folders**.
Opening settings or choosing **Decide later** leaves the old scope in effect.
**Active legacy folders stay shared globally even after workspace deletion.** You can turn off
**Receive shared glossaries** in individual workspaces before migrating.

| Choice | Effect on this folder |
| --- | --- |
| Link and keep sharing | Enable local features and global sharing. Deleting the linked workspace ends this grant. |
| Link to this workspace only | Enable local features and withdraw this global share. |
| Keep as a standalone shared folder | Keep sharing globally until you stop sharing. Desktop corrections can apply if enabled. |
| Disable | Remove this legacy grant and keep the file on disk. |

Previously, only workspaces whose main folder matched the saved path had local features.
Review each possible match. Linking an additional folder or an alias can activate automatic dictation corrections.
Suggestions may reappear when legacy global suppression ends.

You can migrate in batches. Choose **Preview changes**, review linked workspaces,
folders that will stay shared and the number left to review, then select **Confirm list**.
You can fix and retry paused entries or remove them.
Older versions cannot represent local-only access or opt-outs.
To downgrade, restore the pre-upgrade configuration and review its sharing scope.

## Correcting dictation automatically

To correct a recurring speech recognition error, mark a rule you have confirmed in the source folder.
For example, add `{"from":"发板","to":"发版","evidence":"user","dictation":true}` to `rules`.
In a workspace, only its own enabled folders can supply these corrections.
Omit `dictation` or set it to `false` to turn off automatic correction.

By default, **Desktop dictation corrections** is off, even for folders shared before upgrading.
You can enable corrections from several projects for the same passage.

1. In **Draft glossary**, click **Review and enable** beside **Desktop dictation corrections**.
   Check the shared workspace folders, standalone shared folders and eligible terms.
   For a legacy folder, finish the review and confirm global sharing before using its corrections on the desktop.
2. Mark ambiguous terms **Suggest only** and click **Confirm and enable**.
   For example, you can keep `绘画` (“painting”) on the desktop while your workspace still corrects it
   to `会话` (“conversation”).
   Cancelling leaves your settings unchanged.
3. In **Dictation refinement**, choose **Manual** or **Auto** and keep **Personal dictation corrections** on.
   Typing, pasting, Original mode and refining a selection skip this step.
   Corrections run locally without a model.
   If you use a model later, it receives the corrected text.

Once you confirm, adding or removing shares and editing the glossary affect future dictation.
Existing drafts stay intact. Conflicting spellings block only the affected term.
Under **Desktop and global**, click **View active sources** to see how many terms can be corrected.

Next to **Desktop dictation corrections**, click **Manage** to update exceptions across all sources.
Turn off **Suggest only** for a term and click **Confirm changes** to restore automatic correction.
**Disable** turns off desktop corrections while keeping your exceptions and ordinary suggestions.

[Integration and limits](docs/INTEGRATION.md) · [Documentation index](docs/README.md)
