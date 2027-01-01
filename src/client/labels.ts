const en = {
  review: 'Review terms', base: 'Base glossary', global: 'Shared glossary', workspace: 'Workspace',
  accept: 'Accept', ignore: 'Ignore once',
  select: 'Select all', apply: 'Apply', close: 'Close',
  error: 'Could not finish. Check the draft and glossary, then try again.',
  previousTerm: 'Previous suggestion', nextTerm: 'Next suggestion', clear: 'Clear selection',
  hint: 'Click a suggestion to switch between the two spellings.',
}
export const LABELS = {
  en,
  zh: {
    review: '术语校对', base: '基础词库', global: '已选词库', workspace: '工作区',
    accept: '采用', ignore: '忽略此次',
    select: '全选', apply: '应用', close: '关闭', error: '操作未完成，请核对草稿和词库后重试。',
    previousTerm: '上一处建议', nextTerm: '下一处建议', clear: '取消全选',
    hint: '点击建议，在原词和新写法之间切换。',
  },
  ja: {
    review: '用語の確認', base: '基本辞書', global: '共有用語集', workspace: 'ワークスペース',
    accept: '採用', ignore: '今回のみ無視',
    select: 'すべて選択', apply: '適用', close: '閉じる', error: '操作を完了できませんでした。下書きと辞書を確認して再試行してください。',
    previousTerm: '前の候補', nextTerm: '次の候補', clear: 'すべての選択を解除',
    hint: '候補をクリックすると、元の表記と新しい表記を切り替えられます。',
  },
  de: {
    review: 'Begriffe prüfen', base: 'Grundwortschatz', global: 'Geteiltes Glossar', workspace: 'Arbeitsbereich',
    accept: 'Übernehmen', ignore: 'Einmal ignorieren',
    select: 'Alle auswählen', apply: 'Anwenden', close: 'Schließen', error: 'Vorgang unvollständig. Entwurf und Glossar prüfen und erneut versuchen.',
    previousTerm: 'Vorheriger Vorschlag', nextTerm: 'Nächster Vorschlag', clear: 'Auswahl aufheben',
    hint: 'Klicke auf einen Vorschlag, um zwischen beiden Schreibweisen zu wechseln.',
  },
  es: {
    review: 'Revisar términos', base: 'Diccionario base', global: 'Glosario compartido', workspace: 'Espacio de trabajo',
    accept: 'Aceptar', ignore: 'Omitir una vez',
    select: 'Seleccionar todo', apply: 'Aplicar', close: 'Cerrar', error: 'Operación incompleta. Compruebe el borrador y el glosario e inténtelo de nuevo.',
    previousTerm: 'Sugerencia anterior', nextTerm: 'Sugerencia siguiente', clear: 'Deseleccionar todo',
    hint: 'Haz clic en una sugerencia para cambiar entre las dos formas.',
  },
  fr: {
    review: 'Vérifier les termes', base: 'Dictionnaire de base', global: 'Glossaire partagé', workspace: 'Espace de travail',
    accept: 'Accepter', ignore: 'Ignorer une fois',
    select: 'Tout sélectionner', apply: 'Appliquer', close: 'Fermer', error: 'Opération incomplète. Vérifiez le brouillon et le glossaire puis réessayez.',
    previousTerm: 'Suggestion précédente', nextTerm: 'Suggestion suivante', clear: 'Tout désélectionner',
    hint: 'Cliquez sur une suggestion pour changer de graphie.',
  },
  pt: {
    review: 'Rever termos', base: 'Dicionário base', global: 'Glossário compartilhado', workspace: 'Espaço de trabalho',
    accept: 'Aceitar', ignore: 'Ignorar uma vez',
    select: 'Selecionar tudo', apply: 'Aplicar', close: 'Fechar', error: 'Operação incompleta. Confira o rascunho e o glossário e tente novamente.',
    previousTerm: 'Sugestão anterior', nextTerm: 'Próxima sugestão', clear: 'Desmarcar tudo',
    hint: 'Clique numa sugestão para alternar entre as duas grafias.',
  },
  ru: {
    review: 'Проверить термины', base: 'Базовый словарь', global: 'Общий словарь', workspace: 'Рабочая область',
    accept: 'Принять', ignore: 'Пропустить один раз',
    select: 'Выбрать все', apply: 'Применить', close: 'Закрыть', error: 'Операция не завершена. Проверьте черновик и словарь и повторите попытку.',
    previousTerm: 'Предыдущая подсказка', nextTerm: 'Следующая подсказка', clear: 'Снять выделение',
    hint: 'Нажмите на подсказку, чтобы переключаться между вариантами написания.',
  },
} satisfies Record<string, typeof en>

export type Label = keyof typeof en
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'dsh-draft-glossary': Label }
}
