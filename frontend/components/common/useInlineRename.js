import { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { beginUpdateBlock, useUpdateBlocker } from '@/library/updateSafety';
import { showToast } from '@/components/Layout/Toast';

// onSave(id, newName) → 저장 응답. 항목 라벨을 인풋으로 치환할 때 사용.
export default function useInlineRename(onSave) {
  const [editingId, setEditingId] = useState(null);
  const [value, setValue] = useState('');
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  useUpdateBlocker('editing', editingId != null);
  // Enter와 blur가 같은 값을 중복 저장하거나 이전 응답이 다음 편집을 닫지 않게 한다.
  const edit = useRef(null);

  const start = (id, currentName) => {
    edit.current = { saving: false };
    setSaving(false);
    setEditingId(id);
    setValue(currentName || '');
  };
  const cancel = () => { edit.current = null; setEditingId(null); setValue(''); };
  const submit = async () => {
    const current = edit.current;
    if (!current || current.saving) return;
    const v = value.trim();
    if (!v || editingId == null) return cancel();
    current.saving = true;
    setSaving(true);
    const finish = beginUpdateBlock('saving');
    let saved = false;
    try {
      const response = await onSave(editingId, v);
      saved = response?.data?.status === true;
    } catch {
      // 응답을 받지 못했을 때도 입력값을 유지한다.
    } finally {
      finish();
    }
    if (edit.current !== current) return;
    if (saved) return cancel();
    current.saving = false;
    setSaving(false);
    showToast(t('serviceUpdate.renameFailed'), 'error');
  };

  const inputProps = {
    value,
    readOnly: saving,
    autoFocus: true,
    onChange: (e) => setValue(e.target.value),
    onKeyDown: (e) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Enter') submit();
      if (e.key === 'Escape') cancel();
    },
    onBlur: submit,
    onClick: (e) => e.stopPropagation(),
  };

  return { editingId, start, cancel, inputProps };
}
