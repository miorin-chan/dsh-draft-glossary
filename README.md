# Draft glossary

[简体中文](README.zh.md)

Check terminology locally as you type, paste or dictate.
Review suggestions before applying them.

## Get started

Works with DeepSeek Harness’s native composer as well as compatible ACP and Sideby Note editors.
No microphone, speech plugin or model is required.

Run `pnpm install` in the source checkout to build it.
In **Plugins** > **Add plugin**, choose this directory or use `install_bundle` for it.
The bundle appears as **Draft glossary**.
Disable it in **Plugins** to unload it.

## Review a draft

Type `check github and typescript`. Select the suggestion count to see `GitHub` and its source.
In the native composer, you can also hover over the highlighted `github`.
Accept it, ignore just that occurrence, or disable the rule for this workspace.
Outside a workspace, disabling a rule changes your global preferences.

The preview shows all suggestions in context.
Capitalization changes and standard acronym merges start checked.
For example, `A P I` becomes `API` when you apply the suggestion.
If you add `A P I settings` as a spelling, that phrase stays intact and other occurrences of `A P I` remain eligible.
Choose the occurrences to change, then select **Apply**.
Closing the preview leaves pending suggestions unapplied.
In the native composer, a batch spanning lines or reference chips may take multiple Undo steps.
In ACP and Sideby Note, check the preview before applying changes.
Undo may be unavailable in plain text fields.

In **Plugins** > **Draft glossary**, choose a scope to add a spelling or alias, override a rule or enable it again.
Workspace entries take precedence over global entries, then the base glossary.
In global settings you can turn off the base glossary or explicitly check for updates.
Updates fetch public dictionaries.
Local matching keeps draft text in the composer.

## Use spellings with dictation

Add `Atlas` and leave **Alias** blank to correct `atlas` locally.
You can add an alias later.
Turn on **Include with dictation** for a spelling you want to suggest even when it is absent from the transcript.
Existing entries start unselected.

Choose up to two global spellings and eight per workspace.
Workspace choices fill the eight slots first.
Check the list by source and use **Manage list** to exclude or restore a global spelling in one workspace.
**Stop including** keeps the proofreading rule.

Dictation refinement uses the same local acronym rules.
If merging runs before the model, the text it receives includes those merges.
Turn on **Use personal terms** in **Dictation refinement** to include extra references.
Matching personal rules may reach the model even when you stop including the spelling.
**The selected model may receive included spellings with every refinement, even if you never say them.**
Dictation refinement controls permission and how many references fit.

## Save example sentences

Choose a scope and open **Examples**.
Paste one sentence per line, review the preview and save the new entries.
Each scope holds up to 500 sentences of 96 Unicode code points each.
Pin up to two for priority in every refinement. Workspace pins take precedence.
Unpin a sentence to use it only when relevant, or exclude an inherited one locally.

With **Dictation refinement** installed, you can enable candidate collection in a workspace's **Examples** tab.
It starts off. The local review list holds up to 100 short sentences from dictation sent in the native composer.
A highlight marks later edits and a double underline marks wording you restored.
Ask the agent to review candidates and add useful examples, or select sentences to import or discard yourself.
The reviewing agent sees the candidate text.
Unselected sentences remain until reviewed, even if you turn collection off.
When the list fills up, review some entries to make room.

Turn on **Use examples** in **Dictation refinement** separately.
The selected model can then receive complete sentences, including any you add later.

[Integration and limits](docs/INTEGRATION.md) · [Project documentation](docs/README.md)
