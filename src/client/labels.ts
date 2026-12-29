const en = {
  review: 'Review terms', base: 'Base glossary', global: 'Shared glossary', workspace: 'Workspace',
  accept: 'Accept', ignore: 'Ignore once',
  select: 'Select all', apply: 'Apply', close: 'Close',
  error: 'Could not finish. Check the draft and glossary, then try again.',
  hint: 'Capitalization and standard acronym merges are preselected.',
}
export const LABELS = {
  en,
  zh: {
    review: '术语校对', base: '基础词库', global: '已选词库', workspace: '工作区',
    accept: '采用', ignore: '忽略此次',
    select: '全选', apply: '应用', close: '关闭', error: '操作未完成，请核对草稿和词库后重试。',
    hint: '默认勾选大小写调整和标准缩写合并。',
  },
  ja: {
    review: '用語の確認', base: '基本辞書', global: '共有用語集', workspace: 'ワークスペース',
    accept: '採用', ignore: '今回のみ無視',
    select: 'すべて選択', apply: '適用', close: '閉じる', error: '操作を完了できませんでした。下書きと辞書を確認して再試行してください。',
    hint: '大文字と小文字の変更と標準略語の結合が初期選択されています。',
  },
  de: {
    review: 'Begriffe prüfen', base: 'Grundwortschatz', global: 'Geteiltes Glossar', workspace: 'Arbeitsbereich',
    accept: 'Übernehmen', ignore: 'Einmal ignorieren',
    select: 'Alle auswählen', apply: 'Anwenden', close: 'Schließen', error: 'Vorgang unvollständig. Entwurf und Glossar prüfen und erneut versuchen.',
    hint: 'Änderungen der Groß- und Kleinschreibung und Standardabkürzungen sind vorausgewählt.',
  },
  es: {
    review: 'Revisar términos', base: 'Diccionario base', global: 'Glosario compartido', workspace: 'Espacio de trabajo',
    accept: 'Aceptar', ignore: 'Omitir una vez',
    select: 'Seleccionar todo', apply: 'Aplicar', close: 'Cerrar', error: 'Operación incompleta. Compruebe el borrador y el glosario e inténtelo de nuevo.',
    hint: 'Se preseleccionan los cambios de mayúsculas y la unión de siglas estándar.',
  },
  fr: {
    review: 'Vérifier les termes', base: 'Dictionnaire de base', global: 'Glossaire partagé', workspace: 'Espace de travail',
    accept: 'Accepter', ignore: 'Ignorer une fois',
    select: 'Tout sélectionner', apply: 'Appliquer', close: 'Fermer', error: 'Opération incomplète. Vérifiez le brouillon et le glossaire puis réessayez.',
    hint: 'Les changements de casse et la fusion des sigles standard sont présélectionnés.',
  },
  pt: {
    review: 'Rever termos', base: 'Dicionário base', global: 'Glossário compartilhado', workspace: 'Espaço de trabalho',
    accept: 'Aceitar', ignore: 'Ignorar uma vez',
    select: 'Selecionar tudo', apply: 'Aplicar', close: 'Fechar', error: 'Operação incompleta. Confira o rascunho e o glossário e tente novamente.',
    hint: 'As alterações de maiúsculas e a junção de siglas padrão estão pré-selecionadas.',
  },
  ru: {
    review: 'Проверить термины', base: 'Базовый словарь', global: 'Общий словарь', workspace: 'Рабочая область',
    accept: 'Принять', ignore: 'Пропустить один раз',
    select: 'Выбрать все', apply: 'Применить', close: 'Закрыть', error: 'Операция не завершена. Проверьте черновик и словарь и повторите попытку.',
    hint: 'По умолчанию выбраны изменения регистра и объединение стандартных аббревиатур.',
  },
} satisfies Record<string, typeof en>

export type Label = keyof typeof en
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'dsh-draft-glossary': Label }
}
