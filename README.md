# Draft glossary

[简体中文](README.zh.md)

Check terminology locally as you type, paste or dictate.
Review suggestions before applying them.

## Get started

Use DeepSeek Harness `>=0.3.0-rc.4 <0.3.1-0` with its native composer or a compatible ACP or Sideby Note editor.
No microphone, speech plugin or model is required.
If an older Qwen or dictation plugin still manages the glossary, disable that version first.
Draft glossary reads the existing data in place.

Run `pnpm install` in the source checkout to build it.
In **Plugins** > **Add plugin**, choose this directory or use `install_bundle` for it.
The bundle appears as **Draft glossary**.
Disable it in **Plugins** to unload it.

## Review a draft

Type `check github and typescript`. Select the suggestion count to see `GitHub` and its source.
In the native composer, you can also hover over the highlighted `github`.
Accept it, ignore just that occurrence, or disable the rule for this workspace.
Outside a workspace, disabling a rule changes your global preferences.

The preview shows all suggestions in context. Only capitalization changes start checked.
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

Turn on **Use personal terms** in **Dictation refinement** to use references.
Matching personal rules may reach the model even when you stop including the spelling.
**The selected model may receive included spellings with every refinement, even if you never say them.**
Dictation refinement controls permission and how many references fit.

[Integration and limits](docs/INTEGRATION.md) · [Project documentation](docs/README.md)
