import { useTranslation } from 'react-i18next';

export default function CanvasSaveError({ save }) {
  const { t } = useTranslation();
  if (!save.error) return null;

  return (
    <div className="CanvasSaveError">
      <span role="alert">{save.error}</span>
      <button type="button" onClick={save.close}>{t('canvas.status.retry')}</button>
      <button type="button" onClick={save.leave} disabled={save.saving}>{t('canvas.status.leave')}</button>
    </div>
  );
}
