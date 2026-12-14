import { memo } from 'react';
import { ensureRenderableHtml } from '@/library/ensureHtml';
import { sanitizeHtml } from '@/library/sanitize';

// 같은 HTML을 다시 주입하면 읽기 화면에서 렌더링한 수식과 갱신된 참조 칩이 사라진다.
export default memo(function TaskDescReadonly({ content, contentRef, onClick }) {
  return (
    <div
      ref={contentRef}
      className="TaskDescReadonly"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(ensureRenderableHtml(content)) }}
      onClick={onClick}
    />
  );
});
