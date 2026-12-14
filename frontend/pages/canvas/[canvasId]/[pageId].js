import { useTranslation } from 'react-i18next';
import Head from 'next/head';
import CanvasPageView from '@/components/Canvas/CanvasPageView';
import RefPanelPageLayout from '@/components/shared/RefPanelPageLayout';

export default function CanvasPageRoute() {
  const { t } = useTranslation();
  return (
    <>
      <Head>
        <title>{t('misc.pageTitles.canvasPage')}</title>
      </Head>
      {/* 주석으로 돌아올 때 읽기 전용 미리보기만 닫는다. 태스크 패널은 편집 중일 수 있다. */}
      <RefPanelPageLayout scrollTopButton>
        {(setPreviewRef, previewRef) => (
          <CanvasPageView
            onRefClick={setPreviewRef}
            onClosePreview={previewRef && previewRef.type !== 'task' ? () => setPreviewRef(null) : null}
          />
        )}
      </RefPanelPageLayout>
    </>
  );
}
