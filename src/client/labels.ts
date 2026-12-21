const en = {
  review: 'Review terms', base: 'Base glossary', global: 'Global', workspace: 'Workspace',
  muted: 'Disabled', undo: 'Undo',
  accept: 'Accept', ignore: 'Ignore once', mute: 'Disable here', muteAll: 'Disable globally',
  select: 'Select all', apply: 'Apply', close: 'Close',
  error: 'Could not finish. Check the draft and glossary, then try again.',
  hint: 'Only capitalization changes are preselected.',
}
export const LABELS = {
  en,
  zh: {
    muted: '已停用', undo: '撤销',
    review: '术语校对', base: '基础词库', global: '个人全局', workspace: '工作区',
    accept: '采用', ignore: '忽略此次', mute: '在此工作区停用', muteAll: '全局停用',
    select: '全选', apply: '应用', close: '关闭', error: '操作未完成，请核对草稿和词库后重试。',
    hint: '默认只勾选大小写调整。',
  },
  ja: {
    muted: '無効にしました', undo: '元に戻す',
    review: '用語の確認', base: '基本辞書', global: '個人', workspace: 'ワークスペース',
    accept: '採用', ignore: '今回のみ無視', mute: 'このワークスペースで無効にする', muteAll: '全体で無効にする',
    select: 'すべて選択', apply: '適用', close: '閉じる', error: '操作を完了できませんでした。下書きと辞書を確認して再試行してください。',
    hint: '大文字と小文字の変更のみ初期選択されています。',
  },
  de: {
    muted: 'Deaktiviert', undo: 'Rückgängig',
    review: 'Begriffe prüfen', base: 'Grundwortschatz', global: 'Persönlich', workspace: 'Arbeitsbereich',
    accept: 'Übernehmen', ignore: 'Einmal ignorieren', mute: 'Hier deaktivieren', muteAll: 'Global deaktivieren',
    select: 'Alle auswählen', apply: 'Anwenden', close: 'Schließen', error: 'Vorgang unvollständig. Entwurf und Glossar prüfen und erneut versuchen.',
    hint: 'Nur Änderungen der Groß- und Kleinschreibung sind vorausgewählt.',
  },
  es: {
    muted: 'Desactivado', undo: 'Deshacer',
    review: 'Revisar términos', base: 'Diccionario base', global: 'Personal', workspace: 'Espacio de trabajo',
    accept: 'Aceptar', ignore: 'Omitir una vez', mute: 'Desactivar aquí', muteAll: 'Desactivar globalmente',
    select: 'Seleccionar todo', apply: 'Aplicar', close: 'Cerrar', error: 'Operación incompleta. Comprueba el borrador y el glosario e inténtalo de nuevo.',
    hint: 'Solo se preseleccionan los cambios de mayúsculas y minúsculas.',
  },
  fr: {
    muted: 'Désactivé', undo: 'Annuler',
    review: 'Vérifier les termes', base: 'Dictionnaire de base', global: 'Personnel', workspace: 'Espace de travail',
    accept: 'Accepter', ignore: 'Ignorer une fois', mute: 'Désactiver ici', muteAll: 'Désactiver partout',
    select: 'Tout sélectionner', apply: 'Appliquer', close: 'Fermer', error: 'Opération incomplète. Vérifiez le brouillon et le glossaire puis réessayez.',
    hint: 'Seuls les changements de casse sont présélectionnés.',
  },
  pt: {
    muted: 'Desativado', undo: 'Desfazer',
    review: 'Rever termos', base: 'Dicionário base', global: 'Pessoal', workspace: 'Espaço de trabalho',
    accept: 'Aceitar', ignore: 'Ignorar uma vez', mute: 'Desativar aqui', muteAll: 'Desativar globalmente',
    select: 'Selecionar tudo', apply: 'Aplicar', close: 'Fechar', error: 'Operação incompleta. Confira o rascunho e o glossário e tente novamente.',
    hint: 'Só as alterações de maiúsculas e minúsculas estão pré-selecionadas.',
  },
  ru: {
    muted: 'Отключено', undo: 'Отменить',
    review: 'Проверить термины', base: 'Базовый словарь', global: 'Личный', workspace: 'Рабочая область',
    accept: 'Принять', ignore: 'Пропустить один раз', mute: 'Отключить здесь', muteAll: 'Отключить везде',
    select: 'Выбрать все', apply: 'Применить', close: 'Закрыть', error: 'Операция не завершена. Проверьте черновик и словарь и повторите попытку.',
    hint: 'По умолчанию выбраны только изменения регистра.',
  },
} satisfies Record<string, typeof en>

export type Label = keyof typeof en
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'dsh-draft-glossary': Label }
}
