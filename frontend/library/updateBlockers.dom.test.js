// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { getUpdateBlockers, beginUpdateBlock, useUpdateBlocker } from './updateSafety';

it('keeps every editor and unfinished request independent across unmounts', () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  function Editor({ active }) {
    useUpdateBlocker('comment', active);
    useUpdateBlocker('chat', true, 7);
    return null;
  }
  const render = active => act(() => root.render(<StrictMode><Editor active={active} /></StrictMode>));
  render(true);
  const finishOne = beginUpdateBlock('saving');
  const finishTwo = beginUpdateBlock('saving');
  expect(getUpdateBlockers()).toHaveLength(4);
  render(false);
  finishOne();
  finishOne();
  expect(getUpdateBlockers()).toEqual([{reason:'chat',roomId:7}, {reason:'saving'}]);
  act(() => root.unmount());
  expect(getUpdateBlockers()).toEqual([{reason:'saving'}]);
  finishTwo();
  expect(getUpdateBlockers()).toEqual([]);
});
