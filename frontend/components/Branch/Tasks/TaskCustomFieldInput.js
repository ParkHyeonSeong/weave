import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import DatePicker from '@/components/common/DatePicker';
import { useUpdateBlocker } from '@/library/updateSafety';
import { TaskSaveRecovery, useTaskDraftSave } from './TaskSaveRecovery';

const toDraft = (value) => (value == null ? '' : String(value));
const parseText = (text) => text || null;
const parseNumber = (text) => (text ? Number(text) : null);

/**
 * 태스크 상세 패널·풀페이지 공용 커스텀 필드 입력.
 *
 * text/number/url은 입력하는 동안 로컬 초안만 바꾸고, 칸을 벗어나거나(blur) Enter를 누를 때
 * 한 번 저장한다. 서버 값에 묶인 제어 입력으로 키마다 저장하면 저장·재조회가 입력을 따라잡지
 * 못해 칸이 원래 값으로 되돌아간다. checkbox/select/date는 고르는 즉시 저장한다.
 *
 * @param {(value: string|number|boolean|null) => Promise<boolean>} onSave 저장 성공 여부를 반환한다(null = 비움).
 */
export default function TaskCustomFieldInput({ field, value, onSave, className }) {
  const { t } = useTranslation();
  switch (field.field_type) {
    case 'text':
      return <DraftInput className={className} type="text" value={value} parse={parseText} onSave={onSave} placeholder={field.field_name} />;
    case 'number':
      return <DraftInput className={className} type="number" value={value} parse={parseNumber} onSave={onSave} />;
    case 'date':
      return <DatePicker size="sm" value={value || null} onChange={onSave} />;
    case 'checkbox':
      return <input type="checkbox" checked={!!value} onChange={(e) => onSave(e.target.checked)} />;
    case 'select':
      return (
        <select className={className} value={value || ''} onChange={(e) => onSave(e.target.value || null)}>
          <option value="">{t('branchTasks.selectPlaceholder')}</option>
          {(field.field_options || []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
        </select>
      );
    case 'url':
      return <DraftInput className={className} type="url" value={value} parse={parseText} onSave={onSave} placeholder="https://..." />;
    default:
      return <DraftInput className={className} type="text" value={value} parse={parseText} onSave={onSave} />;
  }
}

function DraftInput({ value, parse, onSave, ...inputProps }) {
  const [draft, setDraft] = useState(() => toDraft(value));
  const [dirty, setDirty] = useState(false);
  useUpdateBlocker('editing', dirty);
  const { changed, save, failed, cancel } = useTaskDraftSave(
    value ?? null,
    (next) => next === (value ?? null) || onSave(next),
    () => setDirty(false),
  );

  // 저장 뒤 재조회·실패 되돌리기·다른 사람의 변경으로 값이 바뀌면 칸을 맞춘다 —
  // 단 입력 중인 글자는 덮지 않는다.
  useEffect(() => {
    if (!dirty) setDraft(toDraft(value));
  }, [value, dirty]);

  return (
    <>
      <input
        {...inputProps}
        value={draft}
        onChange={(e) => { changed(); setDirty(true); setDraft(e.target.value); }}
        onBlur={() => { if (dirty) save(parse(draft)); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            if (failed) save(parse(draft), true);
            else e.currentTarget.blur();
          }
        }}
      />
      {failed && <TaskSaveRecovery onRetry={() => save(parse(draft), true)} onCancel={cancel} />}
    </>
  );
}
