import { memo, useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { useTranslation } from 'react-i18next';
import dynamic from 'next/dynamic';
import { Pencil, X, Wifi, WifiOff, Loader, Copy } from 'lucide-react';
import { axios } from '@/library/_axios';
import useCollabProvider from '@/library/useCollabProvider';
import useCollabEditBase from '@/library/useCollabEditBase';
import { useUpdateBlocker } from '@/library/updateSafety';
import useSaveBlocker from '@/hooks/useSaveBlocker';
import CollabStatusBadge from '@/components/shared/CollabStatusBadge';
import { collabStatusKey } from '@/library/collabDelivery';
import { sanitizeHtml } from '@/library/sanitize';
import { applyFallbackBadges, useRefHydration } from '@/library/refHydration';
import { useMathHydration } from '@/library/mathRender';
import PresenceBar from './PresenceBar';
import EntityIcon from '@/components/common/EntityIcon';
import EntityAppearancePopover from '@/components/common/EntityAppearancePopover';
import { copyAsMarkdown } from '@/library/copyMarkdown';
import { buildCanvasEditorExtensions } from './canvasEditorExtensions';
import { showToast } from '@/components/Layout/Toast';
import { getError } from '@/library/errorCode';
import { errorText } from '@/library/errorText';

const CanvasCollabEditor = dynamic(() => import('./CanvasCollabEditor'), { ssr: false });

const OverviewContent = memo(function OverviewContent({ contentRef, content }) {
  return (
    <div
      ref={contentRef}
      className="CanvasOverview__OverviewContent"
      dangerouslySetInnerHTML={{ __html: sanitizeHtml(content) || '<p></p>' }}
    />
  );
});

export default function CanvasOverview() {
  const { t } = useTranslation();
  const router = useRouter();
  const { canvasId } = router.query;
  const [canvas, setCanvas] = useState(null);
  const [overview, setOverview] = useState(null);
  const [isEditing, setIsEditing] = useState(false);
  const [user, setUser] = useState(null);
  // 'saved' | 'saving' | 'error' — HTML content REST 저장(5초 debounce)만 뜻한다. 연결·전달 상태는 따로 본다
  const [saveStatus, setSaveStatus] = useState('saved');
  const trackSave = useSaveBlocker(canvasId);
  useUpdateBlocker('editing', isEditing);
  useUpdateBlocker('saving', saveStatus === 'saving');
  const htmlRef = useRef(null);
  const contentTimerRef = useRef(null);
  const contentSeqRef = useRef(0);  // 마지막 content 변경 번호 — 늦게 끝난 앞 저장이 상태를 덮지 않게
  const contentRef = useRef(null);

  // Header appearance popover
  const iconRef = useRef(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const isAdmin = canvas?.my_role === 'admin';

  useEffect(() => {
    try {
      const profile = JSON.parse(sessionStorage.getItem('profile') || '{}');
      if (profile.user_id) setUser(profile);
    } catch {}
  }, []);

  const fetchCanvas = async () => {
    try {
      const res = await axios.get(`/canvases/${canvasId}`);
      if (res.data.status) setCanvas(res.data.canvas);
    } catch {}
  };

  const fetchOverview = useCallback(async () => {
    if (!canvasId) return;
    try {
      const res = await axios.get(`/canvases/${canvasId}/pages`);
      if (res.data.status) {
        const ov = res.data.pages.find((p) => p.type === 'overview');
        if (ov) {
          const detail = await axios.get(`/canvases/${canvasId}/pages/${ov.page_id}`);
          if (detail.data.status) {
            setOverview(detail.data.page);
          }
        }
      }
    } catch {}
  }, [canvasId]);

  useEffect(() => {
    if (!canvasId) return;
    fetchCanvas();
    fetchOverview();
  }, [canvasId, fetchOverview]);

  // canvas:created 이벤트 수신 (헤더 appearance/일반 설정 변경 반영)
  useEffect(() => {
    if (!canvasId) return;
    const handler = () => fetchCanvas();
    window.addEventListener('canvas:created', handler);
    return () => window.removeEventListener('canvas:created', handler);
  }, [canvasId]);

  // Edit 모드일 때만 WebSocket 연결
  const { ydoc, provider, status, connectedUsers, connection, pending, deliveryRef } = useCollabProvider(
    isEditing && canvasId ? Number(canvasId) : null,
    isEditing && overview?.page_id ? overview.page_id : null,
    isEditing ? user : null
  );
  // 편집기는 방 동기화 뒤에 다시 읽은 개요로 연다. 다시 읽기가 실패하면 알리고 편집을 닫는다(CanvasPageView와 같다 —
  // useCollabEditBase 참고)
  const editBase = useCollabEditBase(provider, isEditing && overview?.page_id ? `/canvases/${canvasId}/pages/${overview.page_id}` : null, (data) => {
    const err = getError(data);
    showToast(errorText(err.code, err.category) ?? t('canvas.editOpenFailed'), 'error');
    handleCloseEdit();
  });

  // 개요가 먼저 도착해도 캔버스 정보까지 있어야 본문이 마운트된다.
  const readingOverview = Boolean(canvas && overview) && !isEditing;

  // 읽기 모드에서 레퍼런스 클릭 핸들러 (task, doc, issue)
  useEffect(() => {
    if (!readingOverview || !contentRef.current) return;
    const handlers = [];

    contentRef.current.querySelectorAll('[data-task-ref]').forEach((el) => {
      el.classList.add('task-ref');
      el.style.cursor = 'pointer';
      const handler = () => {
        const branchId = el.getAttribute('data-branch-id');
        const taskId = el.getAttribute('data-task-id');
        if (branchId && taskId) router.push(`/branch/${branchId}/task/${taskId}`);
      };
      el.addEventListener('click', handler);
      handlers.push({ el, handler });
    });

    contentRef.current.querySelectorAll('[data-doc-ref]').forEach((el) => {
      el.classList.add('doc-ref');
      el.style.cursor = 'pointer';
      const handler = () => {
        const cId = el.getAttribute('data-canvas-id');
        const pId = el.getAttribute('data-page-id');
        if (cId && pId) router.push(`/canvas/${cId}/${pId}`);
      };
      el.addEventListener('click', handler);
      handlers.push({ el, handler });
    });

    contentRef.current.querySelectorAll('[data-issue-ref]').forEach((el) => {
      el.classList.add('issue-ref');
      el.style.cursor = 'pointer';
      const handler = () => {
        const branchId = el.getAttribute('data-branch-id');
        const taskId = el.getAttribute('data-task-id');
        const issueId = el.getAttribute('data-issue-id');
        if (branchId && taskId && issueId) router.push(`/branch/${branchId}/task/${taskId}/issue/${issueId}`);
      };
      el.addEventListener('click', handler);
      handlers.push({ el, handler });
    });

    return () => handlers.forEach(({ el, handler }) => el.removeEventListener('click', handler));
  }, [readingOverview, overview?.content, router]);

  // 읽기 모드에서 ref 칩 폴백 뱃지 주입 (data-* 스냅샷으로 fetch 전 즉시 표시)
  useEffect(() => {
    if (!readingOverview || !contentRef.current) return;
    applyFallbackBadges(contentRef.current);
  }, [readingOverview, overview?.content]);

  // 배치 API로 최신 제목·상태 하이드레이션 + 탭 내 태스크/이슈 변경 이벤트 갱신
  useRefHydration(contentRef, [overview?.content], readingOverview);
  useMathHydration(contentRef, [overview?.content], readingOverview);

  const handleHtmlChange = (html) => {
    htmlRef.current = html;
    setSaveStatus('saving');
    const seq = ++contentSeqRef.current;
    if (contentTimerRef.current) clearTimeout(contentTimerRef.current);
    contentTimerRef.current = setTimeout(async () => {
      if (!overview) return;
      try {
        // origin: 'editor' — 편집기 저장 표지(CanvasPageView.handleHtmlChange와 같다)
        const res = await trackSave('content', axios.patch(`/canvases/${canvasId}/pages/${overview.page_id}`, {
          content: htmlRef.current,
          origin: 'editor',
        }));
        if (seq === contentSeqRef.current) setSaveStatus(res.data.status ? 'saved' : 'error');
      } catch {
        if (seq === contentSeqRef.current) setSaveStatus('error');
      }
    }, 5000);
  };

  // overview 본문(저장 HTML)을 markdown으로 클립보드 복사 — CanvasPageView와 동일 패턴
  const handleCopyMarkdown = () => copyAsMarkdown(overview.content, buildCanvasEditorExtensions());

  const handleCloseEdit = async () => {
    // CanvasPageView.handleCloseEdit와 같은 규칙: 확인 안 된 입력이 있으면 먼저 묻고, 남은 내용을 저장한 뒤 문서를
    // 파기하기 직전에 추적기의 최신값(deliveryRef)으로 다시 판단한다. 취소하면 편집기·새 입력·저장 예약을 그대로 둔다.
    const unconfirmed = () => deliveryRef.current.pending;
    let askedAt = null;
    if (unconfirmed()) {
      if (!window.confirm(t('collab.leaveConfirm'))) return;
      askedAt = htmlRef.current;
    }
    let saved = null;
    let saveFailed = false;   // 마지막 저장 시도가 실패했나
    for (let i = 0; i < 2 && htmlRef.current !== null && htmlRef.current !== saved; i++) {
      saved = htmlRef.current;
      try {
        const res = await trackSave('content', axios.patch(`/canvases/${canvasId}/pages/${overview.page_id}`, {
          content: saved,
          origin: 'editor',
        }));
        saveFailed = !res.data.status;
      } catch {
        saveFailed = true;
      }
    }
    if (unconfirmed() && htmlRef.current !== askedAt && !window.confirm(t('collab.leaveConfirm'))) return;
    if (contentTimerRef.current) clearTimeout(contentTimerRef.current);
    // 저장을 시도한 닫기만 다음 편집의 문구를 정하고(성공 saved·실패 error), 닫기 전에 날아간 저장이 늦게 끝나도 덮지
    // 않는다. 저장 요청이 없던 닫기는 문구를 바꾸지 않는다(CanvasPageView와 같다).
    if (saved !== null) {
      contentSeqRef.current++;
      setSaveStatus(saveFailed ? 'error' : 'saved');
    }
    htmlRef.current = null;
    setIsEditing(false);
    fetchOverview();
  };

  useEffect(() => {
    return () => {
      if (contentTimerRef.current) clearTimeout(contentTimerRef.current);
    };
  }, []);

  if (!canvas) return null;

  return (
    <div className="CanvasOverview" data-update-screen={overview ? 'canvas' : undefined}>
      <div className="CanvasOverview__Header">
        <div className="CanvasOverview__TitleRow">
          <span ref={iconRef} style={{ display: 'inline-flex' }}>
            <EntityIcon
              icon={canvas.icon}
              color={canvas.color}
              size={24}
              entityType="canvas"
              onClick={isAdmin ? () => setPopoverOpen(true) : undefined}
              title={isAdmin ? t('canvas.overview.editAppearance') : undefined}
            />
          </span>
          <EntityAppearancePopover
            anchorRef={iconRef}
            isOpen={popoverOpen}
            onClose={() => setPopoverOpen(false)}
            entityType="canvas"
            entityId={canvas.canvas_id}
            initialIcon={canvas.icon}
            initialColor={canvas.color}
          />
          <h2 className="CanvasOverview__Name">{canvas.canvas_name}</h2>
        </div>
        {canvas.description && (
          <p className="CanvasOverview__Desc">{canvas.description}</p>
        )}
      </div>

      {overview && (
        <div className="CanvasOverview__Overview">
          <div className="CanvasOverview__OverviewTopBar">
            {isEditing ? (
              <>
                <div className="CanvasOverview__StatusGroup">
                  <span className={`CanvasOverview__Status CanvasOverview__Status--${status}`}>
                    {status === 'connected' ? <Wifi size={14} /> :
                     status === 'connecting' ? <Loader size={14} className="CanvasOverview__StatusSpin" /> :
                     <WifiOff size={14} />}
                  </span>
                  {collabStatusKey(connection, pending) ? (
                    <CollabStatusBadge connection={connection} pending={pending} />
                  ) : (
                    <span className="CanvasOverview__SaveStatus">
                      {saveStatus === 'saved' ? t('canvas.status.saved') : saveStatus === 'saving' ? t('common.state.saving') : t('canvas.status.saveFailed')}
                    </span>
                  )}
                </div>
                <div className="CanvasOverview__OverviewActions">
                  <PresenceBar users={connectedUsers} currentUserId={user?.user_id} />
                  <button className="CanvasOverview__OverviewBtn" onClick={handleCloseEdit}>
                    <X size={15} />
                    {t('common.actions.close')}
                  </button>
                </div>
              </>
            ) : (
              <>
                {overview.content ? (
                  <button className="CanvasOverview__OverviewBtn" onClick={handleCopyMarkdown}>
                    <Copy size={15} />
                    {t('canvas.copyAsMarkdown')}
                  </button>
                ) : (
                  <div />
                )}
                <button className="CanvasOverview__OverviewBtn" onClick={() => setIsEditing(true)}>
                  <Pencil size={15} />
                  {t('common.actions.edit')}
                </button>
              </>
            )}
          </div>

          <div className="CanvasOverview__OverviewBody">
            {isEditing ? (
              ydoc && provider && editBase ? (
                <CanvasCollabEditor
                  ydoc={ydoc}
                  provider={provider}
                  canvasId={Number(canvasId)}
                  initialContent={editBase.content || ''}
                  hasExistingYjsState={!!editBase.yjs_state}
                  onHtmlChange={handleHtmlChange}
                />
              ) : (
                <div className="CanvasOverview__Loading">{t('canvas.connecting')}</div>
              )
            ) : (
              <>
                <OverviewContent contentRef={contentRef} content={overview.content} />
                {/* 빈 콘텐츠 안내는 __html 밖의 별도 요소 — 번역 문구를 raw HTML로 흘리지 않는다. */}
                {!overview.content?.trim() && (
                  <p className="CanvasOverview__EmptyHint">{t('canvas.emptyContent')}</p>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
