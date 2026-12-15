// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearUpdateResume, completeUpdateResume, readUpdateResume, reloadHoldReason, saveUpdateResume } from './updateResume';

const scrum = {
  boardId: 4, date: '2026-12-09', day: 2, tab: 'retro', view: 'week',
  retroView: 'person', top: 243, left: 90,
};
afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('restores a single account, target and board, without saving text or credentials', () => {
  expect(saveUpdateResume('old', 'new', 3, { ...scrum, body: 'private' })).toBe(true);
  expect(sessionStorage.getItem('weave:update-resume')).not.toContain('private');
  expect(readUpdateResume('new', 3, 4)?.scrum).toEqual(scrum);
  expect(readUpdateResume('old', 3, 4)).toBeNull();
  expect(readUpdateResume('new', 9, 4)).toBeNull();
  expect(readUpdateResume('new', 3, 7)).toBeNull();
  expect(readUpdateResume('new', 3)).toBeNull();
  clearUpdateResume();
  expect(readUpdateResume('new', 3, 4)).toBeNull();
});

it('suppresses a repeated reload after landing on an old build, and expires stale positions', () => {
  vi.useFakeTimers();
  saveUpdateResume('old', 'new', 3, scrum);
  vi.advanceTimersByTime(61000);
  expect(reloadHoldReason('new', 3)).toBe('retry');
  expect(reloadHoldReason('new', 8)).toBeNull();
  vi.advanceTimersByTime(240000);
  expect(readUpdateResume('new', 3, 4)).toBeNull();
  expect(reloadHoldReason('new', 3)).toBe('retry');
});

it('preserves the cooldown when the completion notification consumes the marker', () => {
  vi.useFakeTimers();
  saveUpdateResume('a', 'b', 3);
  const mark = readUpdateResume('b', 3);
  expect(mark).toBeTruthy();
  completeUpdateResume(mark);
  expect(reloadHoldReason('b', 3)).toBe('cooldown');
  expect(reloadHoldReason('c', 3)).toBe('cooldown');
  vi.advanceTimersByTime(60001);
  expect(reloadHoldReason('c', 3)).toBeNull();
  // B 전환 성공 후 다른 빌드를 직접 열었고, 서버가 다시 B를 제공하는 경우.
  expect(reloadHoldReason('b', 3)).toBeNull();
});

it('fails safely on unavailable storage or corrupt data', () => {
  sessionStorage.setItem('weave:update-resume', '{');
  expect(readUpdateResume('b', 3)).toBeNull();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('disabled'); });
  expect(saveUpdateResume('a', 'b', 3)).toBe(false);
  expect(readUpdateResume('b', 3)).toBeNull();
});
