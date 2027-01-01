const en = {
  review: 'Review terms', base: 'Base glossary', global: 'Shared glossary', workspace: 'Workspace',
  error: 'Could not finish. Check the draft and glossary, then try again.',
}
export const LABELS = {
  en,
  zh: {
    review: '术语校对', base: '基础词库', global: '已选词库', workspace: '工作区',
    error: '操作未完成，请核对草稿和词库后重试。',
  },
  ja: {
    review: '用語の確認', base: '基本辞書', global: '共有用語集', workspace: 'ワークスペース',
    error: '操作を完了できませんでした。下書きと辞書を確認して再試行してください。',
  },
  de: {
    review: 'Begriffe prüfen', base: 'Grundwortschatz', global: 'Geteiltes Glossar', workspace: 'Arbeitsbereich',
    error: 'Vorgang unvollständig. Entwurf und Glossar prüfen und erneut versuchen.',
  },
  es: {
    review: 'Revisar términos', base: 'Diccionario base', global: 'Glosario compartido', workspace: 'Espacio de trabajo',
    error: 'Operación incompleta. Compruebe el borrador y el glosario e inténtelo de nuevo.',
  },
  fr: {
    review: 'Vérifier les termes', base: 'Dictionnaire de base', global: 'Glossaire partagé', workspace: 'Espace de travail',
    error: 'Opération incomplète. Vérifiez le brouillon et le glossaire puis réessayez.',
  },
  pt: {
    review: 'Rever termos', base: 'Dicionário base', global: 'Glossário compartilhado', workspace: 'Espaço de trabalho',
    error: 'Operação incompleta. Confira o rascunho e o glossário e tente novamente.',
  },
  ru: {
    review: 'Проверить термины', base: 'Базовый словарь', global: 'Общий словарь', workspace: 'Рабочая область',
    error: 'Операция не завершена. Проверьте черновик и словарь и повторите попытку.',
  },
} satisfies Record<string, typeof en>

export type Label = keyof typeof en
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'dsh-draft-glossary': Label }
}
