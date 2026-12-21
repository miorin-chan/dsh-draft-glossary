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

Type `check github and typescript`. Hover over `github` to see `GitHub` and its source.
Accept it, ignore just that occurrence, or disable the rule for this workspace.
Outside a workspace, disabling a rule changes your global preferences.

Select the count in the composer to compare all suggestions in context.
Only capitalization changes start checked. Choose the occurrences to change, then select **Apply**.
Closing the preview leaves pending suggestions unapplied.
In the native composer, a batch spanning lines or reference chips may take multiple Undo steps.
In plain text editors, open the count to review suggestions.
Highlighting and hover are available only in the native composer.
The editor handles undo and checks its length limit before applying a batch.

In **Plugins** > **Draft glossary**, choose a scope to add a spelling or alias, override a rule or enable it again.
Workspace entries take precedence over global entries, then the base glossary.
In global settings you can turn off the base glossary or explicitly check for updates.
Updates fetch public dictionaries. Local matching keeps draft text in the composer.
If you opt into terminology in a separate refinement plugin, that plugin can include personal spellings
in model requests.

[Integration and limits](docs/INTEGRATION.md) · [Project documentation](docs/README.md)
